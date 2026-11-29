/*
 * The simulated cloud, for the one simulated board: AWS IoT jobs and the device shadow, and the
 * console's rules for releases on top of them.
 *
 * Jobs behave as AWS IoT's do for a thing: an execution is QUEUED, then IN_PROGRESS, then ends
 * SUCCEEDED, FAILED, REJECTED or CANCELED, and an ended one takes no more updates. $next is the
 * oldest IN_PROGRESS execution, else the oldest QUEUED one. A fw_update document's URL is signed
 * anew each time it is fetched. notify-next goes out when the list changes. An update with a
 * clientToken is answered on update/accepted or update/rejected, with AWS's codes.
 *
 * The console's rules are those of main's console, 2.31.5 (cloud/api/src): a deployment is a cranium-*
 * job with a fw_update document (lib/jobs.mjs), a promotion a gold-* job with a golden_promote
 * document (lib/golden.mjs), and a revoke cancels with force the release's unfinished deployments and
 * its open promotions, as deployments.mjs's cancelUnfinished() does since console 2.31.3 (#329); the
 * rollout tick of 2.31.5 cancels any it missed, which here a revoke never does. `rules` with
 * revoke_cancels_golden false models console 2.31.2, whose revoke found the cranium-* jobs only, so a
 * promotion that a board had not taken stayed queued (#328).
 *
 * Everything here is a placeholder: no endpoint, bucket or account, and nothing reaches AWS.
 */

#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cloud.h"
#include "golden_record.h"
#include "sim.h"

#define RELEASES_MAX 16
#define JOBS_MAX     32
#define QUEUE_MAX    32
/* From publish to delivery, each way. */
#define LATENCY_MS   50

struct release {
	struct fw_version version;
	char board[24];
	uint32_t layout;
	uint8_t *image;
	size_t length;
	char sha256[2 * SIM_SHA256_SIZE + 1];
	uint8_t hash_tlv[SIM_SHA256_SIZE];
	bool revoked;
};

enum job_kind {
	JOB_FW,
	JOB_GOLDEN,
};

enum execution_status {
	EXEC_QUEUED,
	EXEC_IN_PROGRESS,
	EXEC_SUCCEEDED,
	EXEC_FAILED,
	EXEC_REJECTED,
	EXEC_CANCELED,
};

static const char *const status_names[] = {
	[EXEC_QUEUED] = "QUEUED",       [EXEC_IN_PROGRESS] = "IN_PROGRESS",
	[EXEC_SUCCEEDED] = "SUCCEEDED", [EXEC_FAILED] = "FAILED",
	[EXEC_REJECTED] = "REJECTED",   [EXEC_CANCELED] = "CANCELED",
};

struct job {
	char id[OTA_JOB_ID_MAX + 1];
	enum job_kind kind;
	struct fw_version version;
	/* For a promotion: the record's hex. For a deployment: the release's index. */
	char record[2 * GOLDEN_RECORD_SIZE + 1];
	int release;
	enum execution_status status;
	char details[256];
	int version_number;
	int64_t queued_at;
};

struct queued {
	int64_t due;
	uint32_t epoch;
	struct sim_cloud_message message;
};

static struct {
	struct release releases[RELEASES_MAX];
	int release_count;
	struct job jobs[JOBS_MAX];
	int job_count;
	struct queued queue[QUEUE_MAX];
	int queue_count;
	bool connected;
	uint32_t epoch;
	uint32_t golden_counter;
	uint32_t suffix;
	uint32_t signatures;
	bool revoke_cancels_golden;
	cJSON *shadow;
} cloud;

void sim_cloud_reset(void)
{
	for (int i = 0; i < cloud.release_count; i++) {
		free(cloud.releases[i].image);
	}
	if (cloud.shadow != NULL) {
		cJSON_Delete(cloud.shadow);
	}
	memset(&cloud, 0, sizeof(cloud));
	cloud.shadow = cJSON_CreateObject();
	/* Console 2.31.3 (#329) and later, as main has it: a revoke cancels the release's promotions too. */
	cloud.revoke_cancels_golden = true;
}

static bool terminal(enum execution_status status)
{
	return status != EXEC_QUEUED && status != EXEC_IN_PROGRESS;
}

static void tell(const char *what, cJSON *fields)
{
	if (fields == NULL) {
		fields = cJSON_CreateObject();
	}
	cJSON_AddStringToObject(fields, "what", what);
	sim_emit("cloud", fields);
}

static void enqueue(const struct sim_cloud_message *message)
{
	if (!cloud.connected || cloud.queue_count == QUEUE_MAX) {
		return;
	}
	cloud.queue[cloud.queue_count].due = sim_now_ms() + LATENCY_MS;
	cloud.queue[cloud.queue_count].epoch = cloud.epoch;
	cloud.queue[cloud.queue_count].message = *message;
	cloud.queue_count++;
}

static void notify_next(void)
{
	static struct sim_cloud_message message;

	memset(&message, 0, sizeof(message));
	message.kind = SIM_CLOUD_NOTIFY_NEXT;
	enqueue(&message);
}

void sim_cloud_set_connected(bool connected)
{
	if (connected != cloud.connected) {
		cloud.epoch++;
		cloud.queue_count = 0;
	}
	cloud.connected = connected;
}

bool sim_cloud_take(int64_t now_ms, struct sim_cloud_message *message)
{
	if (cloud.queue_count == 0 || cloud.queue[0].due > now_ms) {
		return false;
	}
	*message = cloud.queue[0].message;
	cloud.queue_count--;
	memmove(cloud.queue, cloud.queue + 1, (size_t)cloud.queue_count * sizeof(cloud.queue[0]));
	return true;
}

/* ---- what the board's cloud.c would send -------------------------------------------------------- */

static struct job *find_job(const char *id)
{
	for (int i = 0; i < cloud.job_count; i++) {
		if (strcmp(cloud.jobs[i].id, id) == 0) {
			return &cloud.jobs[i];
		}
	}
	return NULL;
}

static struct job *next_job(void)
{
	for (int i = 0; i < cloud.job_count; i++) {
		if (cloud.jobs[i].status == EXEC_IN_PROGRESS) {
			return &cloud.jobs[i];
		}
	}
	for (int i = 0; i < cloud.job_count; i++) {
		if (cloud.jobs[i].status == EXEC_QUEUED) {
			return &cloud.jobs[i];
		}
	}
	return NULL;
}

static cJSON *job_document(const struct job *job)
{
	cJSON *document = cJSON_CreateObject();

	if (job->kind == JOB_GOLDEN) {
		cJSON_AddStringToObject(document, "op", "golden_promote");
		cJSON_AddNumberToObject(document, "v", 1);
		cJSON_AddStringToObject(document, "record", job->record);
	} else {
		const struct release *release = &cloud.releases[job->release];
		cJSON *fw = cJSON_CreateObject();
		char url[200];

		/* AWS IoT signs the placeholder's URL anew at every fetch. */
		(void)snprintf(url, sizeof(url), "%s%s.bin?X-Amz-Expires=600&X-Amz-Signature=sim%u",
			       SIM_URL_PREFIX, release->sha256, (unsigned int)++cloud.signatures);
		cJSON_AddStringToObject(document, "op", "fw_update");
		cJSON_AddNumberToObject(document, "v", 1);
		cJSON_AddStringToObject(fw, "version", sim_version_text(&release->version));
		cJSON_AddNumberToObject(fw, "size", (double)release->length);
		cJSON_AddStringToObject(fw, "sha256", release->sha256);
		cJSON_AddStringToObject(fw, "url", url);
		cJSON_AddItemToObject(document, "fw", fw);
	}
	return document;
}

int cloud_jobs_request_next(void)
{
	static struct sim_cloud_message message;
	const struct job *job = next_job();
	cJSON *root;
	char *text;

	if (!cloud.connected) {
		return -ENOTCONN;
	}

	root = cJSON_CreateObject();
	cJSON_AddNumberToObject(root, "timestamp", (double)(sim_now_ms() / 1000));
	if (job != NULL) {
		cJSON *execution = cJSON_AddObjectToObject(root, "execution");

		cJSON_AddStringToObject(execution, "jobId", job->id);
		cJSON_AddStringToObject(execution, "status", status_names[job->status]);
		cJSON_AddNumberToObject(execution, "queuedAt", (double)(job->queued_at / 1000));
		cJSON_AddNumberToObject(execution, "versionNumber", job->version_number);
		cJSON_AddNumberToObject(execution, "executionNumber", 1);
		cJSON_AddItemToObject(execution, "jobDocument", job_document(job));
	}

	text = cJSON_PrintUnformatted(root);
	cJSON_Delete(root);
	if (text == NULL) {
		return -ENOMEM;
	}
	memset(&message, 0, sizeof(message));
	message.kind = SIM_CLOUD_NEXT;
	(void)snprintf(message.payload, sizeof(message.payload), "%s", text);
	free(text);
	enqueue(&message);
	return 0;
}

static bool parse_status(const char *text, enum execution_status *out)
{
	for (size_t i = 0; i < sizeof(status_names) / sizeof(status_names[0]); i++) {
		if (text != NULL && strcmp(text, status_names[i]) == 0) {
			*out = (enum execution_status)i;
			return true;
		}
	}
	return false;
}

int cloud_jobs_update(const char *job_id, const char *body_json)
{
	static struct sim_cloud_message message;
	cJSON *body;
	const cJSON *token;
	struct job *job;
	enum execution_status wanted = EXEC_QUEUED;
	const char *code = NULL;
	cJSON *fields;

	if (!cloud.connected) {
		return -ENOTCONN;
	}

	body = cJSON_Parse(body_json);
	job = find_job(job_id);
	if (body == NULL || !parse_status(cJSON_GetStringValue(cJSON_GetObjectItem(body, "status")),
					  &wanted) || wanted == EXEC_QUEUED) {
		code = "InvalidRequest";
	} else if (job == NULL) {
		code = "ResourceNotFound";
	} else if (job->status == EXEC_CANCELED) {
		code = "InvalidStateTransition";
	} else if (terminal(job->status)) {
		code = "TerminalStateReached";
	} else if (wanted == EXEC_REJECTED && job->status == EXEC_IN_PROGRESS) {
		code = "InvalidStateTransition";
	}

	fields = cJSON_CreateObject();
	cJSON_AddStringToObject(fields, "job", job_id);
	if (body != NULL && cJSON_GetObjectItem(body, "status") != NULL) {
		cJSON_AddItemToObject(fields, "status",
				      cJSON_Duplicate(cJSON_GetObjectItem(body, "status"), true));
	}
	if (body != NULL && cJSON_GetObjectItem(body, "statusDetails") != NULL) {
		cJSON_AddItemToObject(fields, "details",
				      cJSON_Duplicate(cJSON_GetObjectItem(body, "statusDetails"), true));
	}
	cJSON_AddBoolToObject(fields, "accepted", code == NULL);
	if (code != NULL) {
		cJSON_AddStringToObject(fields, "code", code);
	}
	tell("job_update", fields);

	if (code == NULL) {
		char *details = cJSON_PrintUnformatted(cJSON_GetObjectItem(body, "statusDetails"));

		job->status = wanted;
		job->version_number++;
		(void)snprintf(job->details, sizeof(job->details), "%s", details != NULL ? details : "{}");
		free(details);
		if (terminal(wanted)) {
			notify_next();
		}
	}

	token = body != NULL ? cJSON_GetObjectItem(body, "clientToken") : NULL;
	if (cJSON_IsString(token) && strlen(token->valuestring) >= 2) {
		memset(&message, 0, sizeof(message));
		message.kind = SIM_CLOUD_ACK;
		message.token_kind = token->valuestring[0];
		message.token_sequence = (uint16_t)atoi(token->valuestring + 1);
		message.accepted = code == NULL;
		/* cloud.c: everything but a busy or failing service is final. */
		message.permanent = code != NULL;
		enqueue(&message);
	}

	cJSON_Delete(body);
	return 0;
}

void sim_cloud_shadow_report(cJSON *reported)
{
	cJSON *state = cJSON_GetObjectItem(cloud.shadow, "reported");
	cJSON *item;

	if (!cloud.connected) {
		cJSON_Delete(reported);
		return;
	}
	if (state == NULL) {
		state = cJSON_AddObjectToObject(cloud.shadow, "reported");
	}
	while ((item = reported->child) != NULL) {
		cJSON_DetachItemViaPointer(reported, item);
		/*
		 * Not cJSON_ReplaceItemInObject(): it frees the new item's key before it copies the key it is
		 * given, which is that one. Adding copies the key first.
		 */
		cJSON_DeleteItemFromObject(state, item->string);
		cJSON_AddItemToObject(state, item->string, item);
	}
	cJSON_Delete(reported);
}

const uint8_t *sim_cloud_image_for(const char *file, size_t *length)
{
	const char *name = strrchr(file, '/');

	name = name != NULL ? name + 1 : file;
	for (int i = 0; i < cloud.release_count; i++) {
		const struct release *release = &cloud.releases[i];

		if (strncmp(name, release->sha256, 2 * SIM_SHA256_SIZE) == 0 &&
		    strncmp(name + 2 * SIM_SHA256_SIZE, ".bin", 4) == 0) {
			*length = release->length;
			return release->image;
		}
	}
	return NULL;
}

/* ---- the console's rules ------------------------------------------------------------------------ */

static struct release *find_release(const struct fw_version *version)
{
	for (int i = 0; i < cloud.release_count; i++) {
		if (fw_version_compare(&cloud.releases[i].version, version) == 0) {
			return &cloud.releases[i];
		}
	}
	return NULL;
}

static void hex(const uint8_t *bytes, size_t length, char *out)
{
	for (size_t i = 0; i < length; i++) {
		(void)snprintf(out + 2 * i, 3, "%02x", bytes[i]);
	}
	out[2 * length] = '\0';
}

/* lib/jobs.mjs and lib/golden.mjs: the prefix, the version, a counter for a promotion, a time, 4 hex. */
static void job_id(char *out, size_t len, const char *prefix, const struct fw_version *version,
		   uint32_t counter)
{
	int64_t seconds = sim_now_ms() / 1000;
	char stamp[20];
	char middle[16] = "";

	(void)snprintf(stamp, sizeof(stamp), "20261201T%02d%02d%02dZ", (int)(seconds / 3600 % 24),
		       (int)(seconds / 60 % 60), (int)(seconds % 60));
	if (counter != 0) {
		(void)snprintf(middle, sizeof(middle), "-c%u", (unsigned int)counter);
	}
	(void)snprintf(out, len, "%s-%u-%u-%u-b%u%s-%s-%04x", prefix, version->major, version->minor,
		       version->revision, (unsigned int)version->build, middle, stamp,
		       (unsigned int)(++cloud.suffix & 0xffff));
}

static struct job *new_job(enum job_kind kind, const struct fw_version *version)
{
	struct job *job;

	if (cloud.job_count == JOBS_MAX) {
		return NULL;
	}
	job = &cloud.jobs[cloud.job_count++];
	memset(job, 0, sizeof(*job));
	job->kind = kind;
	job->version = *version;
	job->status = EXEC_QUEUED;
	job->version_number = 1;
	job->queued_at = sim_now_ms();
	(void)snprintf(job->details, sizeof(job->details), "{}");
	return job;
}

static cJSON *job_json(const struct job *job)
{
	cJSON *item = cJSON_CreateObject();

	cJSON_AddStringToObject(item, "id", job->id);
	cJSON_AddStringToObject(item, "kind", job->kind == JOB_GOLDEN ? "golden_promote" : "fw_update");
	cJSON_AddStringToObject(item, "version", sim_version_text(&job->version));
	cJSON_AddStringToObject(item, "status", status_names[job->status]);
	cJSON_AddItemToObject(item, "details", cJSON_Parse(job->details));
	return item;
}

static int read_version(const cJSON *command, struct fw_version *version, char *error, size_t len)
{
	const char *text = cJSON_GetStringValue(cJSON_GetObjectItem(command, "version"));

	if (text == NULL || fw_version_parse(text, version) != 0) {
		(void)snprintf(error, len, "\"version\" must be a version such as 1.20.0+0");
		return -EINVAL;
	}
	return 0;
}

static cJSON *add_release(const cJSON *command, const char **error_class, char *error, size_t len)
{
	struct sim_image_spec spec;
	struct release *release;
	const char *board = cJSON_GetStringValue(cJSON_GetObjectItem(command, "board"));
	const cJSON *layout = cJSON_GetObjectItem(command, "layout");
	const cJSON *size = cJSON_GetObjectItem(command, "size");
	uint8_t digest[SIM_SHA256_SIZE];
	cJSON *reply;

	memset(&spec, 0, sizeof(spec));
	if (read_version(command, &spec.version, error, len) != 0) {
		*error_class = "argument";
		return NULL;
	}
	if (find_release(&spec.version) != NULL) {
		*error_class = "cloud";
		(void)snprintf(error, len, "release %s exists", sim_version_text(&spec.version));
		return NULL;
	}
	if (cloud.release_count == RELEASES_MAX) {
		*error_class = "cloud";
		(void)snprintf(error, len, "at most %d releases", RELEASES_MAX);
		return NULL;
	}
	(void)snprintf(spec.board, sizeof(spec.board), "%s", board != NULL ? board : "nrf7002dk");
	spec.layout = cJSON_IsNumber(layout) ? (uint32_t)layout->valuedouble : 1;
	spec.legacy = cJSON_IsTrue(cJSON_GetObjectItem(command, "legacy"));
	spec.bad_hash = cJSON_IsTrue(cJSON_GetObjectItem(command, "bad_hash"));
	/* A size of the whole file, as the console lists it: the body is what is left of it. */
	spec.body_size = 200 * 1024;
	if (cJSON_IsNumber(size)) {
		if (size->valuedouble < 1024 || size->valuedouble > SIM_SLOT_SIZE) {
			*error_class = "argument";
			(void)snprintf(error, len, "\"size\" must be 1024 to %u bytes", SIM_SLOT_SIZE);
			return NULL;
		}
		spec.body_size = (uint32_t)size->valuedouble - 0x200 - 160;
	}

	release = &cloud.releases[cloud.release_count];
	memset(release, 0, sizeof(*release));
	/* The slot's size, so that a release too large for it can be offered and refused. */
	release->image = malloc(SIM_SLOT_SIZE + 1024);
	if (release->image == NULL) {
		*error_class = "internal";
		(void)snprintf(error, len, "out of memory");
		return NULL;
	}
	release->length = sim_image_build(&spec, release->image, SIM_SLOT_SIZE + 1024, release->hash_tlv);
	if (release->length == 0) {
		free(release->image);
		*error_class = "argument";
		(void)snprintf(error, len, "the image does not fit, or \"board\" is not 1 to 16 characters");
		return NULL;
	}
	cloud.release_count++;
	release->version = spec.version;
	(void)snprintf(release->board, sizeof(release->board), "%s", spec.legacy ? "" : spec.board);
	release->layout = spec.legacy ? 0 : spec.layout;
	sim_sha256(release->image, release->length, digest);
	hex(digest, sizeof(digest), release->sha256);
	/* What the bucket serves is not what the release recorded: a byte of the body changed after upload. */
	if (cJSON_IsTrue(cJSON_GetObjectItem(command, "tampered"))) {
		release->image[release->length / 2] ^= 0x01;
	}

	reply = cJSON_CreateObject();
	cJSON_AddStringToObject(reply, "version", sim_version_text(&release->version));
	cJSON_AddNumberToObject(reply, "size", (double)release->length);
	cJSON_AddStringToObject(reply, "sha256", release->sha256);
	return reply;
}

static cJSON *deploy(const cJSON *command, const char **error_class, char *error, size_t len)
{
	struct fw_version version;
	struct release *release;
	struct job *job;
	cJSON *reply;

	if (read_version(command, &version, error, len) != 0) {
		*error_class = "argument";
		return NULL;
	}
	release = find_release(&version);
	*error_class = "cloud";
	if (release == NULL) {
		(void)snprintf(error, len, "no release %s", sim_version_text(&version));
		return NULL;
	}
	if (release->revoked) {
		(void)snprintf(error, len, "release %s is revoked", sim_version_text(&version));
		return NULL;
	}
	job = new_job(JOB_FW, &version);
	if (job == NULL) {
		(void)snprintf(error, len, "at most %d jobs", JOBS_MAX);
		return NULL;
	}
	job->release = (int)(release - cloud.releases);
	job_id(job->id, sizeof(job->id), "cranium", &version, 0);
	notify_next();

	reply = cJSON_CreateObject();
	cJSON_AddStringToObject(reply, "job", job->id);
	return reply;
}

static void cancel(struct job *job, cJSON *list)
{
	job->status = EXEC_CANCELED;
	job->version_number++;
	cJSON_AddItemToArray(list, cJSON_CreateString(job->id));
}

static cJSON *revoke(const cJSON *command, const char **error_class, char *error, size_t len)
{
	struct fw_version version;
	struct release *release;
	cJSON *reply;
	cJSON *cancelled;

	if (read_version(command, &version, error, len) != 0) {
		*error_class = "argument";
		return NULL;
	}
	release = find_release(&version);
	if (release == NULL) {
		*error_class = "cloud";
		(void)snprintf(error, len, "no release %s", sim_version_text(&version));
		return NULL;
	}

	release->revoked = true;
	reply = cJSON_CreateObject();
	cancelled = cJSON_AddArrayToObject(reply, "cancelled");
	for (int i = 0; i < cloud.job_count; i++) {
		struct job *job = &cloud.jobs[i];

		if (terminal(job->status) || fw_version_compare(&job->version, &version) != 0) {
			continue;
		}
		/* cancelUnfinished(): the gold-* jobs too since console 2.31.3, the cranium-* ones only before. */
		if (job->kind == JOB_FW || cloud.revoke_cancels_golden) {
			cancel(job, cancelled);
		}
	}
	if (cJSON_GetArraySize(cancelled) > 0) {
		notify_next();
	}
	return reply;
}

static cJSON *promote_golden(const cJSON *command, const char **error_class, char *error, size_t len)
{
	struct fw_version version;
	struct release *release;
	struct golden_record record;
	uint8_t bytes[GOLDEN_RECORD_SIZE];
	struct job *job;
	cJSON *reply;

	if (read_version(command, &version, error, len) != 0) {
		*error_class = "argument";
		return NULL;
	}
	release = find_release(&version);
	*error_class = "cloud";
	if (release == NULL || release->revoked) {
		(void)snprintf(error, len, "no release %s that is not revoked", sim_version_text(&version));
		return NULL;
	}
	job = new_job(JOB_GOLDEN, &version);
	if (job == NULL) {
		(void)snprintf(error, len, "at most %d jobs", JOBS_MAX);
		return NULL;
	}

	/* tools/golden_promote.py's record, signed with the simulator's marker instead of the golden key. */
	memset(&record, 0, sizeof(record));
	record.pin.counter = ++cloud.golden_counter;
	record.pin.size = (uint32_t)release->length;
	record.pin.version.major = version.major;
	record.pin.version.minor = version.minor;
	record.pin.version.revision = version.revision;
	record.pin.version.build = version.build;
	memcpy(record.pin.sha256, release->hash_tlv, sizeof(record.pin.sha256));
	record.sig_len = SIM_GOLDEN_SIGNATURE_LEN;
	memcpy(record.sig, SIM_GOLDEN_SIGNATURE, SIM_GOLDEN_SIGNATURE_LEN);
	golden_record_encode(&record, bytes);
	hex(bytes, sizeof(bytes), job->record);
	job_id(job->id, sizeof(job->id), "gold", &version, record.pin.counter);
	notify_next();

	reply = cJSON_CreateObject();
	cJSON_AddStringToObject(reply, "job", job->id);
	cJSON_AddNumberToObject(reply, "counter", record.pin.counter);
	return reply;
}

cJSON *sim_cloud_command(const cJSON *command, const char **error_class, char *error, size_t error_len)
{
	const char *op = cJSON_GetStringValue(cJSON_GetObjectItem(command, "op"));
	cJSON *reply;

	*error_class = "argument";
	if (op == NULL) {
		(void)snprintf(error, error_len, "\"op\" is missing");
		return NULL;
	}

	if (strcmp(op, "release") == 0) {
		return add_release(command, error_class, error, error_len);
	}
	if (strcmp(op, "deploy") == 0) {
		return deploy(command, error_class, error, error_len);
	}
	if (strcmp(op, "revoke") == 0) {
		return revoke(command, error_class, error, error_len);
	}
	if (strcmp(op, "promote_golden") == 0) {
		return promote_golden(command, error_class, error, error_len);
	}
	if (strcmp(op, "cancel") == 0) {
		const char *id = cJSON_GetStringValue(cJSON_GetObjectItem(command, "job"));
		struct job *job = id != NULL ? find_job(id) : NULL;

		if (job == NULL) {
			*error_class = "cloud";
			(void)snprintf(error, error_len, "no such job");
			return NULL;
		}
		reply = cJSON_CreateObject();
		if (!terminal(job->status)) {
			cancel(job, cJSON_AddArrayToObject(reply, "cancelled"));
			notify_next();
		}
		return reply;
	}
	if (strcmp(op, "jobs") == 0) {
		cJSON *list;

		reply = cJSON_CreateObject();
		list = cJSON_AddArrayToObject(reply, "jobs");
		for (int i = 0; i < cloud.job_count; i++) {
			cJSON_AddItemToArray(list, job_json(&cloud.jobs[i]));
		}
		return reply;
	}
	if (strcmp(op, "releases") == 0) {
		cJSON *list;

		reply = cJSON_CreateObject();
		list = cJSON_AddArrayToObject(reply, "releases");
		for (int i = 0; i < cloud.release_count; i++) {
			const struct release *release = &cloud.releases[i];
			cJSON *item = cJSON_CreateObject();

			cJSON_AddStringToObject(item, "version", sim_version_text(&release->version));
			cJSON_AddStringToObject(item, "board", release->board);
			cJSON_AddNumberToObject(item, "layout", release->layout);
			cJSON_AddNumberToObject(item, "size", (double)release->length);
			cJSON_AddStringToObject(item, "sha256", release->sha256);
			cJSON_AddBoolToObject(item, "revoked", release->revoked);
			cJSON_AddItemToArray(list, item);
		}
		return reply;
	}
	if (strcmp(op, "shadow") == 0) {
		reply = cJSON_CreateObject();
		cJSON_AddItemToObject(reply, "shadow", cJSON_Duplicate(cloud.shadow, true));
		return reply;
	}
	if (strcmp(op, "rules") == 0) {
		const cJSON *rule = cJSON_GetObjectItem(command, "revoke_cancels_golden");

		if (rule != NULL) {
			if (!cJSON_IsBool(rule)) {
				(void)snprintf(error, error_len, "\"revoke_cancels_golden\" is true or false");
				return NULL;
			}
			cloud.revoke_cancels_golden = cJSON_IsTrue(rule);
		}
		reply = cJSON_CreateObject();
		cJSON_AddBoolToObject(reply, "revoke_cancels_golden", cloud.revoke_cancels_golden);
		return reply;
	}

	(void)snprintf(error, error_len, "no cloud op \"%s\"", op);
	return NULL;
}
