/**
 * The AWS adapter: the only module that imports the AWS SDK.
 *
 * Handlers never see an SDK client, command, exception or Date. They call the methods
 * below and get plain values back. Times are epoch milliseconds or null. An outcome a
 * handler has to tell apart (an object or version that already exists, a missing
 * shadow, an unknown job) is a return value. Anything else is thrown as an Error with
 *
 *   name = "AwsError", code = "throttled" | "failed", operation = the AWS operation,
 *   awsError = the AWS error name, awsStatus = the HTTP status or null
 *
 * and a message for the log. test/fake-aws.mjs implements the same interface in
 * memory; keep the two in step.
 *
 * createAws(env) reads AWS_REGION, STATE_TABLE, AUDIT_TABLE, EVENTS_TABLE, FIRMWARE_BUCKET,
 * THING_GROUP, PRESIGN_ROLE_ARN and USER_POOL_ID. Every method is async. Arguments are
 * expected to be validated already: thing names, job ids and keys go to AWS as given.
 * A call that AWS does not answer within a few seconds is given up and reported as a
 * failure like any other.
 *
 * Things and shadows
 *   listGroupThings()             -> string[]        names of all things in the group, any order
 *   listThingPrincipals(thing)    -> string[]        principal ARNs; [] for an unknown thing
 *   getShadow(thing)              -> object | null   the classic shadow document as parsed JSON
 *                                                    ({ state, metadata, version, timestamp });
 *                                                    null when the thing has no shadow
 *
 * Jobs (times in ms; a status is the AWS string, e.g. "IN_PROGRESS")
 *   listJobs()                    -> [{ jobId, status, createdAt, lastUpdatedAt, completedAt }]
 *                                    every job of the account, any order
 *   describeJob(jobId)            -> null for an unknown job, else
 *                                    { jobId, status, description, things: string[],
 *                                      createdAt, lastUpdatedAt, completedAt,
 *                                      forceCanceled: boolean, reasonCode: string | null,
 *                                      counts: { queued, inProgress, succeeded, failed, rejected,
 *                                                canceled, timedOut, removed } }
 *                                    things are the thing names among the job's targets
 *   listJobExecutionsForJob(jobId)
 *                                 -> [{ thing, status, queuedAt, startedAt, lastUpdatedAt,
 *                                       executionNumber }]; [] for an unknown job
 *   describeJobExecution(jobId, thing)
 *                                 -> null if there is none, else
 *                                    { thing, status, statusDetails: { [key]: string },
 *                                      queuedAt, startedAt, lastUpdatedAt, executionNumber,
 *                                      secondsLeft: number | null, forceCanceled: boolean }
 *                                    statusDetails is what the board wrote: untrusted
 *   listJobExecutionsForThing(thing)
 *                                 -> [{ jobId, status, queuedAt, startedAt, lastUpdatedAt,
 *                                       executionNumber }]; [] for an unknown thing
 *   createJob({ jobId, things, document, description, urlExpiresInSec, inProgressTimeoutMinutes })
 *                                 -> { ok: true }
 *                                  | { ok: false, reason: "exists" }            the id is taken
 *                                  | { ok: false, reason: "target_not_found" }  a thing is gone
 *                                    a snapshot job on exactly these things (names); document
 *                                    and description are text; AWS IoT presigns the download
 *                                    URL in the document with the presign role
 *   cancelJob({ jobId, force, reasonCode, comment })
 *                                 -> { ok: true }
 *                                  | { ok: false, reason: "not_found" }
 *                                  | { ok: false, reason: "refused", detail }   AWS will not
 *                                    cancel the job in the state it is in
 *                                    force: also cancel executions that are in progress
 *
 * Firmware objects (key is the S3 key, body a Buffer, sha256Base64 its SHA-256 in base64)
 *   putFirmwareObject({ key, body, sha256Base64 })
 *                                 -> { stored: true }
 *                                  | { stored: false, reason: "exists" }        the key is taken;
 *                                    nothing was written
 *   getFirmwareObject(key)        -> Buffer | null   null for a missing object, and for a revoked one,
 *                                    which the bucket refuses to serve
 *   tagFirmwareRevoked(key)       -> { ok: true } | { ok: false, reason: "not_found" }
 *   presignPiUpload({ key, size, expiresIn })
 *                                 -> { url, headers, expiresAt }  a URL a browser PUTs a Raspberry Pi image
 *                                    package to (lib/pi-images.mjs): signed for exactly that size and
 *                                    "only if new", which the bucket demands under firmware/; `headers`
 *                                    are the ones the request must carry as they are
 *   createSourceUpload({ key })   -> { uploadId }   a multipart upload of a Pi OS source image (boot or root
 *                                    partition, up to 64 GiB) under pi-os-sources/, outside firmware/: S3
 *                                    cannot hold a part upload to "only if new", which firmware/ demands.
 *                                    Boards are never sent these; the builder reads them.
 *   presignSourcePart({ key, uploadId, partNumber, size, expiresIn })
 *                                 -> { url, expiresAt }   a URL to PUT one part to, signed for that size
 *   completeSourceUpload({ key, uploadId, parts: [{ number, etag }] })
 *                                 -> { ok: true } | { ok: false, reason: "exists" | "invalid" }
 *                                    the parts joined, "only if new"; invalid: a part is missing or wrong
 *   presignSourceDownload({ key, expiresIn })
 *                                 -> { url, expiresAt }   a URL to GET a Pi OS release's boot or root image from,
 *                                    for cranium-flash-golden to write onto a new Pi's card
 *   headFirmwareObject(key)       -> { size } | null   what S3 holds under that key, null for nothing
 *   getFirmwareRange(key, first, last)
 *                                 -> Buffer | null   bytes first to last (both kept) of an object; null
 *                                    for a missing or revoked one, as getFirmwareObject
 *
 * Releases (state table; an item is the release plus pk and sk). Items hold plain data
 * only: text, finite numbers, booleans, null, lists and maps. Anything else is a TypeError.
 *   getRelease(sk)                -> object | null   consistent read
 *   listReleases()                -> object[]        highest sk first
 *   highestReleaseKey()           -> string | null   the highest sk ever registered,
 *                                                    revoked releases included
 *   registerRelease({ sk, release })
 *                                 -> { ok: true }
 *                                  | { ok: false, reason: "exists" }            this sk is registered
 *                                  | { ok: false, reason: "not_newer", highest } sk is not above the
 *                                    highest sk ever registered (highest: that sk, or null)
 *                                  | { ok: false, reason: "conflict" }          a concurrent write
 *                                    one transaction: the release is stored and the pointer to
 *                                    the highest sk is advanced, or neither happens
 *   markReleaseRevoked({ sk, revoked })
 *                                 -> { ok: true, release }  the item after the change
 *                                  | { ok: false, reason: "not_active" }  no such release, or it
 *                                    is not active
 *   markRevocationEnforced({ sk, at })
 *                                 -> { ok: true, release }  the item after the change
 *                                  | { ok: false, reason: "not_pending" }  no such release, it is
 *                                    not revoked, or the time is on record already
 *                                    records revoked.enforcedAt = at (an ISO time), once
 *   setReleaseNotes({ sk, notes })
 *                                 -> { ok: true, release }  the item after the change
 *                                  | { ok: false, reason: "not_found" }  no such release
 *                                    replaces the note of a release, active or revoked; nothing else
 *   setReleaseGolden({ sk, golden })
 *                                 -> { ok: true, release }  the item after the change
 *                                  | { ok: false, reason: "not_available" }  no such active release,
 *                                    or it has a promotion record already
 *                                    sets golden = { record, counter, uploadedBy, uploadedAt }, once
 *
 * API tokens (state table, pk "TOK"; sk is the SHA-256 of the token in hex, never the token)
 *   getToken(sk)                  -> object | null   consistent read
 *   listTokens(ownerSub)          -> object[]        that person's tokens, any order, revoked and
 *                                                    expired ones included; consistent read
 *   putToken({ sk, token })       -> { ok: true } | { ok: false, reason: "exists" }  never replaces
 *   markTokenRevoked({ sk, ownerSub, at })
 *                                 -> { ok: true, token }  the item after the change
 *                                  | { ok: false, reason: "not_active" }  no such token of that
 *                                    owner, or it is revoked already
 *                                    sets revokedAt = at (an ISO time), once
 *
 * Audit (audit table; an item carries sk = "<ISO time>#<request id>")
 *   putAudit(item)                -> { ok: true } | { ok: false, reason: "exists" }
 *   queryAudit({ before, after, limit, partition })
 *                                 partition: "AUD" (the console's entries, the default) or "CUS"
 *                                 (what customers did on the customer site); searchAudit the same
 *                                 -> object[]   at most `limit` items, highest sk first, only
 *                                               items with sk below `before` unless it is null,
 *                                               and above `after` unless it is null or absent
 *   searchAudit({ low, high, before, actions, outcomes, text, limit, budget })
 *                                 -> { items, read, next }  a Query of the log's key between low
 *                                               and high (sk, both ends kept) below `before` (left
 *                                               out) unless it is null, highest first, filtered to
 *                                               `actions`, `outcomes` and entries whose target, e-mail
 *                                               or request id hold `text` (searchSpellings), each
 *                                               unless null. It stops once limit + 1 match or `budget`
 *                                               items have been read: `items` are at most limit + 1,
 *                                               `read` how many were read, `next` the sk the read
 *                                               stopped at when the budget ran out, else null
 *
 * Events (events table; pk = thing name, sk "E#<ISO time>#<6 hex>" for an event,
 * "S#<ISO time>" for a sample: lib/events.mjs; "L#<ISO time>#<boot>.<seq>" for a line of a
 * board's log and "K#<boot>.<seq>" for its claim: lib/lines.mjs). Reads are eventually consistent.
 *   queryEvents({ thing, low, high, kinds, tags, text, level, limit })
 *                                 -> object[]   that board's items with low <= sk <= high,
 *                                               highest sk first, at most `limit`; only those
 *                                               whose kind is in `kinds` unless it is null, whose
 *                                               tag is in `tags` unless it is null, whose text,
 *                                               what or tag holds `text` (searchSpellings) unless
 *                                               it is null, and of `level` (warn, or info: not
 *                                               warn) unless it is null
 *   querySamples({ thing, low, high })
 *                                 -> object[]   that board's items with low <= sk <= high,
 *                                               lowest sk first
 *
 * The update history (events table, pk "UPD#<thing>": the facts of lib/updates.mjs)
 *   queryUpdateFacts(thing)       -> object[]   every item of that board's partition of facts,
 *                                               lowest sk first, read consistently
 *   putUpdateFact(item)           -> { ok: true }  stored: there was none with its key, or one with
 *                                                  a later `at`
 *                                  | { ok: false, reason: "kept" }  one as early or earlier is there
 *
 * createEventStore(env) is the recorder's adapter (recorder.mjs). It reads AWS_REGION and
 * EVENTS_TABLE only, and has three methods, all PutItem: putUpdateFact as above, and
 *   putEvent(item)                -> undefined   stores an item of the events table as it is;
 *                                               an item with the same key is replaced
 *   claimLine({ pk, sk, at, ttl })
 *                                 -> { ok: true }  stored: there was no claim, or one with the
 *                                                  same `at`, or one more than SAME_LINE_MS away
 *                                  | { ok: false, reason: "same_line" }  a claim within
 *                                                  SAME_LINE_MS of `at` and not equal to it
 *
 * Users (Cognito user pool; the username is the token's sub)
 *   getUser(sub)                  -> { enabled: boolean, status: string, email: string, name: string } | null
 *                                    (name: the first word of its given name or name, '' if it has none)
 *   listUserGroups(sub)           -> string[]   [] for an unknown user
 *
 * The fleet (docs/fleet.md: board types, groups, staged rollouts)
 *   describeThing(thing)          -> { attributes: { [name]: string } } | null for an unknown thing
 *   createJob takes two more, optional, for a wave of a staged rollout, passed to AWS as they are:
 *     rollout                     jobExecutionsRolloutConfig: { maximumPerMinute, exponentialRate:
 *                                 { baseRatePerMinute, incrementFactor, rateIncreaseCriteria:
 *                                   { numberOfSucceededThings } } }
 *     abort                       abortConfig: { criteriaList: [{ failureType, action: "CANCEL",
 *                                   thresholdPercentage, minNumberOfExecutedThings }] }
 *   Fleet records in the state table, in these partitions only: "GRP" (groups), "ROL" (staged
 *   rollouts), "SEEN" (what a phone last saw of a board), "ALR" (the alert rules), "HEALTH" (the daily
 *   health snapshots), "RPT" (the weekly reports), "SCH" (scheduled starts), "NAME" (board names given in the
 *   console, lib/names.mjs) and "PIIMG" (the Raspberry Pi images, lib/pi-images.mjs). Any other pk is a TypeError, so that
 *   these can never touch a release or a token. Items hold plain data, as releases do.
 *   getFleetItem({ pk, sk })      -> object | null   consistent read
 *   listFleetItems(pk, { limit }) -> object[]        the partition, highest sk first, at most `limit`
 *                                                    items when given; consistent read
 *   putFleetItem({ pk, sk, item, replace })
 *                                 -> { ok: true } | { ok: false, reason: "exists" }  an item with
 *                                    that key is kept unless `replace` is true
 *   updateFleetItem({ pk, sk, rev, set })
 *                                 -> { ok: true, item }   the item after the change
 *                                  | { ok: false, reason: "changed" }  no such item, or its rev is
 *                                    not `rev`: someone changed it in the meantime
 *                                    sets every field of `set` and rev = rev + 1, in one write
 */

import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  AdminGetUserCommand,
  AdminListGroupsForUserCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import {
  DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
  QueryCommand,
  TransactWriteItemsCommand,
  UpdateItemCommand,
} from '@aws-sdk/client-dynamodb';
import { ECSClient, RunTaskCommand } from '@aws-sdk/client-ecs';
import {
  CancelJobCommand,
  CreateJobCommand,
  DescribeJobCommand,
  DescribeJobExecutionCommand,
  DescribeThingCommand,
  IoTClient,
  ListJobExecutionsForJobCommand,
  ListJobExecutionsForThingCommand,
  ListJobsCommand,
  ListThingPrincipalsCommand,
  ListThingsInThingGroupCommand,
} from '@aws-sdk/client-iot';
import { GetThingShadowCommand, IoTDataPlaneClient } from '@aws-sdk/client-iot-data-plane';
import {
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  PutObjectTaggingCommand,
  S3Client,
} from '@aws-sdk/client-s3';

import { AUDIT_PK, CUSTOMER_ACTIONS_PK } from './lib/audit.mjs';
import { SAME_LINE_MS } from './lib/lines.mjs';
import { presignUrl } from './lib/presign.mjs';
import { searchSpellings } from './lib/validate.mjs';
import { FACT_PARTITION, accountName, factPartition } from './lib/updates.mjs';

// The largest page the list operations of AWS IoT allow, and of Cognito for groups.
const PAGE_SIZE = 250;
const GROUP_PAGE_SIZE = 60;
// A list longer than this is not this project's: stop instead of reading for ever.
const MAX_PAGES = 40;

// How long one attempt of a call may take, in milliseconds: to connect, without a
// byte arriving, and in all. AWS answers these calls in well under a second. Both
// attempts of a call that gets no answer are over after 10 s, which leaves the
// request time to say so before its own deadline (app.mjs).
const CONNECT_TIMEOUT_MS = 1000;
const IDLE_TIMEOUT_MS = 3000;
const CALL_TIMEOUT_MS = 4000;
const MAX_ATTEMPTS = 2;

const RELEASE_PK = 'REL';
// The most kinds a query of the events table may filter on.
const MAX_KINDS = 16;
const POINTER_KEY = Object.freeze({ pk: { S: 'META' }, sk: { S: 'HIGHEST' } });
const AUDIT_PKS = Object.freeze([AUDIT_PK, CUSTOMER_ACTIONS_PK]);
const TOKEN_PK = 'TOK';
// The partitions of the fleet's records (handlers/groups.mjs, handlers/rollouts.mjs, handlers/fleet.mjs).
// PIIMG: the Raspberry Pi images (console 2.30.0, lib/pi-images.mjs). PIOS: the Pi OS updates (lib/pi-os.mjs).
const FLEET_PKS = Object.freeze(['GRP', 'ROL', 'SEEN', 'ALR', 'HEALTH', 'RPT', 'SCH', 'NAME', 'PIIMG', 'PIOS']);

const THROTTLING = new Set([
  'ThrottlingException',
  'Throttling',
  'ThrottledException',
  'TooManyRequestsException',
  'RequestLimitExceeded',
  'ProvisionedThroughputExceededException',
  'RequestThrottled',
  'RequestThrottledException',
  'SlowDown',
]);

/**
 * The version of the SDK that the Lambda runtime provides. It is not pinned by this
 * project, so the log says which one served a request.
 */
async function sdkVersion() {
  try {
    const manifest = await import('@aws-sdk/client-s3/package.json', { with: { type: 'json' } });
    return String(manifest.default.version);
  } catch {
    try {
      return String(createRequire(import.meta.url)('@aws-sdk/client-s3/package.json').version);
    } catch {
      return 'unknown';
    }
  }
}

console.log(JSON.stringify({ event: 'cold_start', sdkVersion: await sdkVersion(), node: process.version }));

function nameOf(cause) {
  return cause !== null && typeof cause === 'object' && typeof cause.name === 'string' ? cause.name : 'Error';
}

function statusOf(cause) {
  const status = cause?.$metadata?.httpStatusCode;
  return Number.isInteger(status) ? status : null;
}

function isThrottling(cause) {
  return THROTTLING.has(nameOf(cause)) || statusOf(cause) === 429 || cause?.$retryable?.throttling === true;
}

/** The error a handler sees for a failure it cannot act on. Carries no SDK object. */
function failure(operation, cause, code) {
  const error = new Error(`${operation}: ${nameOf(cause)}: ${String(cause?.message ?? cause).slice(0, 300)}`);
  error.name = 'AwsError';
  error.code = code ?? (isThrottling(cause) ? 'throttled' : 'failed');
  error.operation = operation;
  error.awsError = nameOf(cause);
  error.awsStatus = statusOf(cause);
  return error;
}

/** Epoch milliseconds for a timestamp of the SDK, or null. */
function millis(value) {
  return value instanceof Date && Number.isFinite(value.getTime()) ? value.getTime() : null;
}

function count(value) {
  return Number.isInteger(value) && value > 0 ? value : 0;
}

/** The thing name in a thing ARN, or null for any other ARN. */
function thingOfArn(arn) {
  if (typeof arn !== 'string') return null;
  const at = arn.indexOf(':thing/');
  return at === -1 ? null : arn.slice(at + ':thing/'.length);
}

function executionSummary(summary) {
  return {
    status: typeof summary?.status === 'string' ? summary.status : null,
    queuedAt: millis(summary?.queuedAt),
    startedAt: millis(summary?.startedAt),
    lastUpdatedAt: millis(summary?.lastUpdatedAt),
    executionNumber: Number.isFinite(summary?.executionNumber) ? summary.executionNumber : null,
  };
}

/** Read every page of a list operation. `page(token)` returns { items, next }. */
async function everyPage(operation, page) {
  const all = [];
  let token;
  for (let pages = 0; pages < MAX_PAGES; pages += 1) {
    const { items, next } = await page(token);
    all.push(...items);
    if (next === undefined || next === null || next === '') return all;
    token = next;
  }
  throw failure(operation, new Error(`more than ${MAX_PAGES} pages`), 'failed');
}

// DynamoDB attribute values for the plain data this module stores: text, numbers,
// booleans, null, lists and maps.
function toAttribute(value) {
  if (value === null) return { NULL: true };
  if (typeof value === 'string') return { S: value };
  if (typeof value === 'boolean') return { BOOL: value };
  if (typeof value === 'number' && Number.isFinite(value)) return { N: String(value) };
  if (Array.isArray(value)) return { L: value.map(toAttribute) };
  if (typeof value === 'object') return { M: toItem(value) };
  throw new TypeError(`A value of type ${typeof value} cannot be stored`);
}

function toItem(record) {
  const item = {};
  for (const [key, value] of Object.entries(record)) {
    if (value !== undefined) item[key] = toAttribute(value);
  }
  return item;
}

function fromAttribute(attribute) {
  if (attribute === null || typeof attribute !== 'object') return null;
  if (typeof attribute.S === 'string') return attribute.S;
  if (typeof attribute.N === 'string') return Number(attribute.N);
  if (typeof attribute.BOOL === 'boolean') return attribute.BOOL;
  if (attribute.M !== undefined && attribute.M !== null) return fromItem(attribute.M);
  if (Array.isArray(attribute.L)) return attribute.L.map(fromAttribute);
  return null;
}

function fromItem(item) {
  return Object.fromEntries(Object.entries(item).map(([key, value]) => [key, fromAttribute(value)]));
}

function required(env, name) {
  const value = env?.[name];
  if (typeof value !== 'string' || value === '') throw new Error(`Environment variable ${name} is missing`);
  return value;
}

/**
 * The settings of a client. No call may hang: left alone, a call that gets no answer lasts
 * until Lambda stops the function. A call is tried twice at most; the SDK's own default is
 * three times. Every client gets an object of its own: the SDK keeps the one it is given.
 */
function clientSettings(region) {
  return {
    region,
    maxAttempts: MAX_ATTEMPTS,
    requestHandler: {
      connectionTimeout: CONNECT_TIMEOUT_MS,
      socketTimeout: IDLE_TIMEOUT_MS,
      requestTimeout: CALL_TIMEOUT_MS,
      // Without this the SDK only writes a warning when a call takes too long.
      throwOnRequestTimeout: true,
    },
  };
}

/**
 * Query one board's part of the events table between two sort keys, every page of it, up to
 * `limit` items. `filter` is a FilterExpression with its values, or null.
 */
/**
 * The part of a FilterExpression that finds search text in any of `fields` (paths of attribute names, dotted),
 * in each of its spellings: adds its names and values to the ones given.
 */
function searchFilter(text, fields, names, values) {
  const spellings = searchSpellings(text);
  spellings.forEach((spelling, index) => {
    values[`:q${index}`] = { S: spelling };
  });
  const paths = fields.map((field) =>
    field
      .split('.')
      .map((part) => {
        names[`#f_${part}`] = part;
        return `#f_${part}`;
      })
      .join('.')
  );
  const terms = paths.flatMap((path) => spellings.map((_, index) => `contains(${path}, :q${index})`));
  return `(${terms.join(' OR ')})`;
}

async function queryEventTable(
  dynamo,
  table,
  { thing, low, high, forward, limit = Infinity, kinds = null, tags = null, text = null, level = null }
) {
  const names = { '#pk': 'pk', '#sk': 'sk' };
  const values = { ':pk': { S: thing }, ':low': { S: low }, ':high': { S: high } };
  const filters = [];
  for (const [attribute, prefix, wanted] of [
    ['kind', 'k', kinds],
    ['tag', 't', tags],
  ]) {
    if (wanted === null) continue;
    names[`#${attribute}`] = attribute;
    wanted.forEach((value, index) => {
      values[`:${prefix}${index}`] = { S: value };
    });
    filters.push(`#${attribute} IN (${wanted.map((_, index) => `:${prefix}${index}`).join(', ')})`);
  }
  if (level !== null) {
    names['#level'] = 'level';
    values[':warn'] = { S: 'warn' };
    filters.push(level === 'warn' ? '#level = :warn' : '(attribute_not_exists(#level) OR #level <> :warn)');
  }
  if (text !== null) filters.push(searchFilter(text, ['text', 'what', 'tag'], names, values));
  const filter = filters.length > 0 ? filters.join(' AND ') : undefined;
  const items = [];
  let start;
  for (let pages = 0; pages < MAX_PAGES; pages += 1) {
    const input = {
      TableName: table,
      KeyConditionExpression: '#pk = :pk AND #sk BETWEEN :low AND :high',
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
      ScanIndexForward: forward,
      ExclusiveStartKey: start,
    };
    if (filter !== undefined) input.FilterExpression = filter;
    // With a filter, DynamoDB counts the items it read, not the ones it returns.
    if (Number.isFinite(limit) && filter === undefined) input.Limit = limit - items.length;
    const out = await dynamo.send(new QueryCommand(input));
    for (const item of out.Items ?? []) items.push(fromItem(item));
    if (items.length >= limit) return items.slice(0, limit);
    if (out.LastEvaluatedKey === undefined || out.LastEvaluatedKey === null) return items;
    start = out.LastEvaluatedKey;
  }
  throw new Error(`more than ${MAX_PAGES} pages`);
}

/**
 * Put a fact of the update history (lib/updates.mjs) unless one as early or earlier has its key: the
 * first time a board said it is kept, however often it says it again.
 */
async function putFact(dynamo, table, item) {
  if (typeof item?.pk !== 'string' || !item.pk.startsWith(FACT_PARTITION) || !Number.isSafeInteger(item.at)) {
    throw new TypeError('a fact of the update history has a pk "UPD#<thing>" and an `at` in ms');
  }
  try {
    await dynamo.send(
      new PutItemCommand({
        TableName: table,
        Item: toItem(item),
        ConditionExpression: 'attribute_not_exists(#sk) OR #at > :at',
        ExpressionAttributeNames: { '#sk': 'sk', '#at': 'at' },
        ExpressionAttributeValues: { ':at': { N: String(item.at) } },
      })
    );
    return { ok: true };
  } catch (cause) {
    if (nameOf(cause) === 'ConditionalCheckFailedException') return { ok: false, reason: 'kept' };
    throw failure('PutItem', cause);
  }
}

/**
 * @param {Record<string, string|undefined>} env  the Lambda environment
 * @returns the adapter described at the top of this file
 */
export function createAws(env) {
  const region = required(env, 'AWS_REGION');
  const stateTable = required(env, 'STATE_TABLE');
  const auditTable = required(env, 'AUDIT_TABLE');
  const eventsTable = required(env, 'EVENTS_TABLE');
  const bucket = required(env, 'FIRMWARE_BUCKET');
  const thingGroup = required(env, 'THING_GROUP');
  const presignRoleArn = required(env, 'PRESIGN_ROLE_ARN');
  const userPoolId = required(env, 'USER_POOL_ID');
  const builderSettings = {
    cluster: env.PI_OS_BUILDER_CLUSTER_ARN ?? '',
    taskDefinition: env.PI_OS_BUILDER_TASK_ARN ?? '',
    subnets: (env.PI_OS_BUILDER_SUBNET_IDS ?? '').split(',').filter(Boolean),
    securityGroup: env.PI_OS_BUILDER_SECURITY_GROUP_ID ?? '',
  };

  // Job targets are thing ARNs. The partition and the account are those of the presign
  // role, which the stack creates next to everything else.
  const role = /^arn:([a-z0-9-]+):iam::(\d{12}):role\//.exec(presignRoleArn);
  if (!role) throw new Error('Environment variable PRESIGN_ROLE_ARN is not a role ARN');
  const thingArn = (thing) => `arn:${role[1]}:iot:${region}:${role[2]}:thing/${thing}`;

  const settings = () => clientSettings(region);
  const iot = new IoTClient(settings());
  const iotData = new IoTDataPlaneClient(settings());
  const s3 = new S3Client(settings());
  const dynamo = new DynamoDBClient(settings());
  const cognito = new CognitoIdentityProviderClient(settings());
  const ecs = new ECSClient(settings());

  /** Query one partition, highest sort key first, up to `limit` items. */
  async function queryDescending(table, pk, { before = null, after = null, limit = Infinity } = {}) {
    const items = [];
    let start;
    const names = { '#pk': 'pk' };
    const values = { ':pk': { S: pk } };
    let condition = '#pk = :pk';
    if (before !== null && after !== null) {
      // BETWEEN takes both ends; the items at the ends are left out below.
      condition += ' AND #sk BETWEEN :after AND :before';
    } else if (before !== null) {
      condition += ' AND #sk < :before';
    } else if (after !== null) {
      condition += ' AND #sk > :after';
    }
    if (before !== null) values[':before'] = { S: before };
    if (after !== null) values[':after'] = { S: after };
    if (before !== null || after !== null) names['#sk'] = 'sk';
    for (let pages = 0; pages < MAX_PAGES; pages += 1) {
      const input = {
        TableName: table,
        KeyConditionExpression: condition,
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
        ScanIndexForward: false,
        ConsistentRead: true,
        ExclusiveStartKey: start,
      };
      if (Number.isFinite(limit)) input.Limit = limit - items.length;
      const out = await dynamo.send(new QueryCommand(input));
      for (const item of out.Items ?? []) {
        const sk = item.sk?.S;
        if ((before !== null && sk === before) || (after !== null && sk === after)) continue;
        items.push(fromItem(item));
      }
      if (items.length >= limit) return items.slice(0, limit);
      if (out.LastEvaluatedKey === undefined || out.LastEvaluatedKey === null) return items;
      start = out.LastEvaluatedKey;
    }
    throw new Error(`more than ${MAX_PAGES} pages`);
  }

  async function highestRegistered() {
    const out = await dynamo.send(
      new GetItemCommand({
        TableName: stateTable,
        Key: POINTER_KEY,
        ConsistentRead: true,
      })
    );
    const highest = out.Item?.highest?.S;
    return typeof highest === 'string' ? highest : null;
  }

  return Object.freeze({
    async listGroupThings() {
      try {
        return await everyPage('ListThingsInThingGroup', async (nextToken) => {
          const out = await iot.send(
            new ListThingsInThingGroupCommand({
              thingGroupName: thingGroup,
              maxResults: PAGE_SIZE,
              nextToken,
            })
          );
          const items = (out.things ?? []).filter((name) => typeof name === 'string');
          return { items, next: out.nextToken };
        });
      } catch (cause) {
        throw nameOf(cause) === 'AwsError' ? cause : failure('ListThingsInThingGroup', cause);
      }
    },

    async listThingPrincipals(thing) {
      try {
        return await everyPage('ListThingPrincipals', async (nextToken) => {
          const out = await iot.send(
            new ListThingPrincipalsCommand({
              thingName: thing,
              maxResults: PAGE_SIZE,
              nextToken,
            })
          );
          const items = (out.principals ?? []).filter((arn) => typeof arn === 'string');
          return { items, next: out.nextToken };
        });
      } catch (cause) {
        if (nameOf(cause) === 'ResourceNotFoundException') return [];
        throw nameOf(cause) === 'AwsError' ? cause : failure('ListThingPrincipals', cause);
      }
    },

    async getShadow(thing) {
      let payload;
      try {
        ({ payload } = await iotData.send(new GetThingShadowCommand({ thingName: thing })));
      } catch (cause) {
        // 404: the thing has never reported, so there is no shadow.
        if (nameOf(cause) === 'ResourceNotFoundException' || statusOf(cause) === 404) return null;
        throw failure('GetThingShadow', cause);
      }
      try {
        // The payload is the document as bytes.
        return JSON.parse(Buffer.from(payload ?? []).toString('utf8'));
      } catch {
        // The parser's own message would quote the document into the log.
        throw failure('GetThingShadow', new Error('the shadow is not valid JSON'), 'failed');
      }
    },

    async listJobs() {
      try {
        return await everyPage('ListJobs', async (nextToken) => {
          const out = await iot.send(new ListJobsCommand({ maxResults: PAGE_SIZE, nextToken }));
          const items = (out.jobs ?? [])
            .filter((job) => typeof job?.jobId === 'string')
            .map((job) => ({
              jobId: job.jobId,
              status: typeof job.status === 'string' ? job.status : null,
              createdAt: millis(job.createdAt),
              lastUpdatedAt: millis(job.lastUpdatedAt),
              completedAt: millis(job.completedAt),
            }));
          return { items, next: out.nextToken };
        });
      } catch (cause) {
        throw nameOf(cause) === 'AwsError' ? cause : failure('ListJobs', cause);
      }
    },

    async describeJob(jobId) {
      let job;
      try {
        ({ job } = await iot.send(new DescribeJobCommand({ jobId })));
      } catch (cause) {
        if (nameOf(cause) === 'ResourceNotFoundException') return null;
        throw failure('DescribeJob', cause);
      }
      if (job === undefined || job === null) return null;
      const progress = job.jobProcessDetails ?? {};
      return {
        jobId: typeof job.jobId === 'string' ? job.jobId : jobId,
        status: typeof job.status === 'string' ? job.status : null,
        description: typeof job.description === 'string' ? job.description : '',
        things: (job.targets ?? []).map(thingOfArn).filter((name) => name !== null),
        createdAt: millis(job.createdAt),
        lastUpdatedAt: millis(job.lastUpdatedAt),
        completedAt: millis(job.completedAt),
        forceCanceled: job.forceCanceled === true,
        reasonCode: typeof job.reasonCode === 'string' ? job.reasonCode : null,
        counts: {
          queued: count(progress.numberOfQueuedThings),
          inProgress: count(progress.numberOfInProgressThings),
          succeeded: count(progress.numberOfSucceededThings),
          failed: count(progress.numberOfFailedThings),
          rejected: count(progress.numberOfRejectedThings),
          canceled: count(progress.numberOfCanceledThings),
          timedOut: count(progress.numberOfTimedOutThings),
          removed: count(progress.numberOfRemovedThings),
        },
      };
    },

    async listJobExecutionsForJob(jobId) {
      try {
        return await everyPage('ListJobExecutionsForJob', async (nextToken) => {
          const out = await iot.send(
            new ListJobExecutionsForJobCommand({
              jobId,
              maxResults: PAGE_SIZE,
              nextToken,
            })
          );
          const items = [];
          for (const entry of out.executionSummaries ?? []) {
            const thing = thingOfArn(entry?.thingArn);
            if (thing !== null) items.push({ thing, ...executionSummary(entry.jobExecutionSummary) });
          }
          return { items, next: out.nextToken };
        });
      } catch (cause) {
        if (nameOf(cause) === 'ResourceNotFoundException') return [];
        throw nameOf(cause) === 'AwsError' ? cause : failure('ListJobExecutionsForJob', cause);
      }
    },

    async describeJobExecution(jobId, thing) {
      let execution;
      try {
        ({ execution } = await iot.send(new DescribeJobExecutionCommand({ jobId, thingName: thing })));
      } catch (cause) {
        if (nameOf(cause) === 'ResourceNotFoundException') return null;
        throw failure('DescribeJobExecution', cause);
      }
      if (execution === undefined || execution === null) return null;
      // What the board wrote lives one level down, in statusDetails.detailsMap.
      const statusDetails = {};
      for (const [key, value] of Object.entries(execution.statusDetails?.detailsMap ?? {})) {
        if (typeof value === 'string') statusDetails[key] = value;
      }
      const secondsLeft = execution.approximateSecondsBeforeTimedOut;
      return {
        thing,
        ...executionSummary(execution),
        statusDetails,
        secondsLeft: Number.isFinite(secondsLeft) ? secondsLeft : null,
        forceCanceled: execution.forceCanceled === true,
      };
    },

    async listJobExecutionsForThing(thing) {
      try {
        return await everyPage('ListJobExecutionsForThing', async (nextToken) => {
          const out = await iot.send(
            new ListJobExecutionsForThingCommand({
              thingName: thing,
              maxResults: PAGE_SIZE,
              nextToken,
            })
          );
          const items = [];
          for (const entry of out.executionSummaries ?? []) {
            if (typeof entry?.jobId === 'string') {
              items.push({ jobId: entry.jobId, ...executionSummary(entry.jobExecutionSummary) });
            }
          }
          return { items, next: out.nextToken };
        });
      } catch (cause) {
        if (nameOf(cause) === 'ResourceNotFoundException') return [];
        throw nameOf(cause) === 'AwsError' ? cause : failure('ListJobExecutionsForThing', cause);
      }
    },

    async createJob({
      jobId,
      things,
      document,
      description,
      urlExpiresInSec,
      inProgressTimeoutMinutes,
      rollout = null,
      abort = null,
    }) {
      try {
        await iot.send(
          new CreateJobCommand({
            jobId,
            targets: things.map(thingArn),
            targetSelection: 'SNAPSHOT',
            document,
            description,
            presignedUrlConfig: { roleArn: presignRoleArn, expiresInSec: urlExpiresInSec },
            timeoutConfig: { inProgressTimeoutInMinutes: inProgressTimeoutMinutes },
            // A wave of a staged rollout: how fast AWS offers it, and when it stops by itself.
            ...(rollout === null ? {} : { jobExecutionsRolloutConfig: rollout }),
            ...(abort === null ? {} : { abortConfig: abort }),
          })
        );
        return { ok: true };
      } catch (cause) {
        if (nameOf(cause) === 'ResourceAlreadyExistsException') return { ok: false, reason: 'exists' };
        if (nameOf(cause) === 'ResourceNotFoundException') return { ok: false, reason: 'target_not_found' };
        throw failure('CreateJob', cause);
      }
    },

    async cancelJob({ jobId, force, reasonCode, comment }) {
      try {
        await iot.send(new CancelJobCommand({ jobId, force: force === true, reasonCode, comment }));
        return { ok: true };
      } catch (cause) {
        if (nameOf(cause) === 'ResourceNotFoundException') return { ok: false, reason: 'not_found' };
        // The request itself is built from checked values, so a refusal is about the
        // state of the job: it is over, or being deleted.
        if (['InvalidRequestException', 'InvalidStateTransitionException'].includes(nameOf(cause))) {
          return { ok: false, reason: 'refused', detail: String(cause?.message ?? '').slice(0, 200) };
        }
        throw failure('CancelJob', cause);
      }
    },

    async putFirmwareObject({ key, body, sha256Base64 }) {
      for (let attempt = 0; ; attempt += 1) {
        try {
          await s3.send(
            new PutObjectCommand({
              Bucket: bucket,
              Key: key,
              Body: body,
              ContentType: 'application/octet-stream',
              // S3 checks the bytes it received against this digest before it stores them.
              ChecksumAlgorithm: 'SHA256',
              ChecksumSHA256: sha256Base64,
              // Write once: refuse if the key exists. The bucket policy demands this header.
              IfNoneMatch: '*',
            })
          );
          return { stored: true };
        } catch (cause) {
          if (statusOf(cause) === 412 || nameOf(cause) === 'PreconditionFailed') {
            return { stored: false, reason: 'exists' };
          }
          // 409: another write to the same key was in flight. S3 says to try again.
          const raced = statusOf(cause) === 409 || nameOf(cause) === 'ConditionalRequestConflict';
          if (!raced || attempt >= 2) throw failure('PutObject', cause);
          await sleep(100 * (attempt + 1));
        }
      }
    },

    async getFirmwareObject(key) {
      try {
        const answer = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        return Buffer.from(await answer.Body.transformToByteArray());
      } catch (cause) {
        // A revoked image is refused by the bucket policy: 403, the same as missing here.
        if (
          nameOf(cause) === 'NoSuchKey' ||
          nameOf(cause) === 'AccessDenied' ||
          statusOf(cause) === 404 ||
          statusOf(cause) === 403
        )
          return null;
        throw failure('GetObject', cause);
      }
    },

    async presignPiUpload({ key, size, expiresIn }) {
      const { AWS_ACCESS_KEY_ID: accessKeyId, AWS_SECRET_ACCESS_KEY: secretAccessKey } = env;
      if (typeof accessKeyId !== 'string' || accessKeyId === '' || typeof secretAccessKey !== 'string') {
        throw failure('PresignPutObject', new Error('the function has no credentials to sign with'));
      }
      // content-length is the browser's to send; if-none-match the request's to carry, as the bucket demands.
      const signed = presignUrl({
        method: 'PUT',
        host: `${bucket}.s3.${region}.amazonaws.com`,
        key,
        region,
        credentials: { accessKeyId, secretAccessKey, sessionToken: env.AWS_SESSION_TOKEN },
        at: Date.now(),
        expiresIn,
        headers: { 'content-length': String(size), 'if-none-match': '*' },
      });
      return { url: signed.url, headers: { 'if-none-match': '*' }, expiresAt: signed.expiresAt };
    },

    async createSourceUpload({ key }) {
      try {
        const out = await s3.send(
          new CreateMultipartUploadCommand({ Bucket: bucket, Key: key, ContentType: 'application/octet-stream' })
        );
        return { uploadId: out.UploadId };
      } catch (cause) {
        throw failure('CreateMultipartUpload', cause);
      }
    },

    async presignSourcePart({ key, uploadId, partNumber, size, expiresIn }) {
      const { AWS_ACCESS_KEY_ID: accessKeyId, AWS_SECRET_ACCESS_KEY: secretAccessKey } = env;
      if (typeof accessKeyId !== 'string' || accessKeyId === '' || typeof secretAccessKey !== 'string') {
        throw failure('PresignUploadPart', new Error('the function has no credentials to sign with'));
      }
      const signed = presignUrl({
        method: 'PUT',
        host: `${bucket}.s3.${region}.amazonaws.com`,
        key,
        region,
        credentials: { accessKeyId, secretAccessKey, sessionToken: env.AWS_SESSION_TOKEN },
        at: Date.now(),
        expiresIn,
        headers: { 'content-length': String(size) },
        query: { partNumber: String(partNumber), uploadId },
      });
      return { url: signed.url, expiresAt: signed.expiresAt };
    },

    async presignSourceDownload({ key, expiresIn }) {
      const { AWS_ACCESS_KEY_ID: accessKeyId, AWS_SECRET_ACCESS_KEY: secretAccessKey } = env;
      if (typeof accessKeyId !== 'string' || accessKeyId === '' || typeof secretAccessKey !== 'string') {
        throw failure('PresignGetObject', new Error('the function has no credentials to sign with'));
      }
      const signed = presignUrl({
        method: 'GET',
        host: `${bucket}.s3.${region}.amazonaws.com`,
        key,
        region,
        credentials: { accessKeyId, secretAccessKey, sessionToken: env.AWS_SESSION_TOKEN },
        at: Date.now(),
        expiresIn,
      });
      return { url: signed.url, expiresAt: signed.expiresAt };
    },

    async completeSourceUpload({ key, uploadId, parts }) {
      try {
        await s3.send(
          new CompleteMultipartUploadCommand({
            Bucket: bucket,
            Key: key,
            UploadId: uploadId,
            IfNoneMatch: '*',
            MultipartUpload: { Parts: parts.map(({ number, etag }) => ({ PartNumber: number, ETag: etag })) },
          })
        );
        return { ok: true };
      } catch (cause) {
        if (nameOf(cause) === 'PreconditionFailed' || statusOf(cause) === 412) return { ok: false, reason: 'exists' };
        if (['InvalidPart', 'InvalidPartOrder', 'NoSuchUpload', 'EntityTooSmall'].includes(nameOf(cause)))
          return { ok: false, reason: 'invalid' };
        throw failure('CompleteMultipartUpload', cause);
      }
    },

    async startPiOsBuild({ version, from = null }) {
      const { cluster, taskDefinition, subnets, securityGroup } = builderSettings;
      if (!cluster || !taskDefinition || subnets.length === 0 || !securityGroup) return { ok: false };
      try {
        const out = await ecs.send(
          new RunTaskCommand({
            cluster,
            taskDefinition,
            launchType: 'FARGATE',
            platformVersion: 'LATEST',
            count: 1,
            networkConfiguration: {
              awsvpcConfiguration: { subnets, securityGroups: [securityGroup], assignPublicIp: 'ENABLED' },
            },
            overrides: {
              containerOverrides: [
                {
                  name: 'pi-os-builder',
                  // PI_OS_FROM: build only the delta from that release, on demand, onto an active release.
                  environment: [
                    { name: 'PI_OS_VERSION', value: version },
                    ...(from === null ? [] : [{ name: 'PI_OS_FROM', value: from }]),
                  ],
                },
              ],
            },
          })
        );
        return out.tasks?.length === 1 && (out.failures ?? []).length === 0 ? { ok: true } : { ok: false };
      } catch (cause) {
        throw failure('RunTask', cause);
      }
    },

    async headFirmwareObject(key) {
      let out;
      try {
        out = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
      } catch (cause) {
        // A HEAD has no body, so a missing object is a bare 404 (NotFound); a revoked one is refused.
        if (['NotFound', 'NoSuchKey', 'AccessDenied'].includes(nameOf(cause)) || [403, 404].includes(statusOf(cause)))
          return null;
        throw failure('HeadObject', cause);
      }
      return { size: Number.isSafeInteger(out.ContentLength) ? out.ContentLength : -1 };
    },

    async getFirmwareRange(key, first, last) {
      try {
        const answer = await s3.send(
          new GetObjectCommand({ Bucket: bucket, Key: key, Range: `bytes=${first}-${last}` })
        );
        return Buffer.from(await answer.Body.transformToByteArray());
      } catch (cause) {
        if (
          nameOf(cause) === 'NoSuchKey' ||
          nameOf(cause) === 'AccessDenied' ||
          nameOf(cause) === 'InvalidRange' ||
          statusOf(cause) === 404 ||
          statusOf(cause) === 403 ||
          statusOf(cause) === 416
        )
          return null;
        throw failure('GetObject', cause);
      }
    },

    async tagFirmwareRevoked(key) {
      try {
        await s3.send(
          new PutObjectTaggingCommand({
            Bucket: bucket,
            Key: key,
            ChecksumAlgorithm: 'SHA256',
            Tagging: { TagSet: [{ Key: 'revoked', Value: 'true' }] },
          })
        );
        return { ok: true };
      } catch (cause) {
        if (nameOf(cause) === 'NoSuchKey' || statusOf(cause) === 404) return { ok: false, reason: 'not_found' };
        throw failure('PutObjectTagging', cause);
      }
    },

    async getRelease(sk) {
      try {
        const out = await dynamo.send(
          new GetItemCommand({
            TableName: stateTable,
            Key: { pk: { S: RELEASE_PK }, sk: { S: sk } },
            ConsistentRead: true,
          })
        );
        return out.Item === undefined || out.Item === null ? null : fromItem(out.Item);
      } catch (cause) {
        throw failure('GetItem', cause);
      }
    },

    async listReleases() {
      try {
        return await queryDescending(stateTable, RELEASE_PK);
      } catch (cause) {
        throw failure('Query', cause);
      }
    },

    async highestReleaseKey() {
      try {
        return await highestRegistered();
      } catch (cause) {
        throw failure('GetItem', cause);
      }
    },

    async registerRelease({ sk, release }) {
      const item = toItem({ ...release, pk: RELEASE_PK, sk });
      try {
        await dynamo.send(
          new TransactWriteItemsCommand({
            TransactItems: [
              {
                Put: {
                  TableName: stateTable,
                  Item: item,
                  ConditionExpression: 'attribute_not_exists(#pk)',
                  ExpressionAttributeNames: { '#pk': 'pk' },
                },
              },
              {
                Update: {
                  TableName: stateTable,
                  Key: POINTER_KEY,
                  UpdateExpression: 'SET #highest = :sk',
                  ConditionExpression: 'attribute_not_exists(#highest) OR #highest < :sk',
                  ExpressionAttributeNames: { '#highest': 'highest' },
                  ExpressionAttributeValues: { ':sk': { S: sk } },
                  ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
                },
              },
            ],
          })
        );
        return { ok: true };
      } catch (cause) {
        if (nameOf(cause) !== 'TransactionCanceledException') throw failure('TransactWriteItems', cause);
        // One reason per item of the request, in the same order.
        const reasons = Array.isArray(cause.CancellationReasons) ? cause.CancellationReasons : [];
        const [put, pointer] = reasons;
        if (put?.Code === 'ConditionalCheckFailed') return { ok: false, reason: 'exists' };
        if (pointer?.Code === 'ConditionalCheckFailed') {
          let highest = pointer.Item?.highest?.S;
          if (typeof highest !== 'string') {
            try {
              highest = await highestRegistered();
            } catch {
              highest = null;
            }
          }
          return { ok: false, reason: 'not_newer', highest };
        }
        if (reasons.some((reason) => reason?.Code === 'TransactionConflict')) {
          return { ok: false, reason: 'conflict' };
        }
        const throttled = reasons.some(
          (reason) => reason?.Code === 'ThrottlingError' || reason?.Code === 'ProvisionedThroughputExceeded'
        );
        throw failure('TransactWriteItems', cause, throttled ? 'throttled' : 'failed');
      }
    },

    async markReleaseRevoked({ sk, revoked }) {
      const info = toAttribute(revoked);
      try {
        const out = await dynamo.send(
          new UpdateItemCommand({
            TableName: stateTable,
            Key: { pk: { S: RELEASE_PK }, sk: { S: sk } },
            UpdateExpression: 'SET #status = :revoked, #revoked = :info',
            // False for an item that does not exist, too.
            ConditionExpression: '#status = :active',
            ExpressionAttributeNames: { '#status': 'status', '#revoked': 'revoked' },
            ExpressionAttributeValues: {
              ':active': { S: 'active' },
              ':revoked': { S: 'revoked' },
              ':info': info,
            },
            ReturnValues: 'ALL_NEW',
          })
        );
        return { ok: true, release: out.Attributes ? fromItem(out.Attributes) : null };
      } catch (cause) {
        if (nameOf(cause) === 'ConditionalCheckFailedException') return { ok: false, reason: 'not_active' };
        throw failure('UpdateItem', cause);
      }
    },

    async markRevocationEnforced({ sk, at }) {
      try {
        const out = await dynamo.send(
          new UpdateItemCommand({
            TableName: stateTable,
            Key: { pk: { S: RELEASE_PK }, sk: { S: sk } },
            UpdateExpression: 'SET #revoked.#enforcedAt = :at',
            // Only a revoked release, and only once: the first time stays on record.
            // False for an item that does not exist, too.
            ConditionExpression: '#status = :revoked AND attribute_not_exists(#revoked.#enforcedAt)',
            ExpressionAttributeNames: { '#status': 'status', '#revoked': 'revoked', '#enforcedAt': 'enforcedAt' },
            ExpressionAttributeValues: { ':revoked': { S: 'revoked' }, ':at': { S: at } },
            ReturnValues: 'ALL_NEW',
          })
        );
        return { ok: true, release: out.Attributes ? fromItem(out.Attributes) : null };
      } catch (cause) {
        if (nameOf(cause) === 'ConditionalCheckFailedException') return { ok: false, reason: 'not_pending' };
        throw failure('UpdateItem', cause);
      }
    },

    async setReleaseGolden({ sk, golden }) {
      try {
        const out = await dynamo.send(
          new UpdateItemCommand({
            TableName: stateTable,
            Key: { pk: { S: RELEASE_PK }, sk: { S: sk } },
            UpdateExpression: 'SET #golden = :golden',
            // Once, and only on a release that is active.
            ConditionExpression: 'attribute_exists(#pk) AND #status = :active AND attribute_not_exists(#golden)',
            ExpressionAttributeNames: { '#golden': 'golden', '#pk': 'pk', '#status': 'status' },
            ExpressionAttributeValues: { ':golden': toAttribute(golden), ':active': { S: 'active' } },
            ReturnValues: 'ALL_NEW',
          })
        );
        return { ok: true, release: out.Attributes ? fromItem(out.Attributes) : null };
      } catch (cause) {
        if (nameOf(cause) === 'ConditionalCheckFailedException') return { ok: false, reason: 'not_available' };
        throw failure('UpdateItem', cause);
      }
    },

    async setReleaseNotes({ sk, notes }) {
      try {
        const out = await dynamo.send(
          new UpdateItemCommand({
            TableName: stateTable,
            Key: { pk: { S: RELEASE_PK }, sk: { S: sk } },
            UpdateExpression: 'SET #notes = :notes',
            // Never makes an item: only a release that is registered.
            ConditionExpression: 'attribute_exists(#pk)',
            ExpressionAttributeNames: { '#notes': 'notes', '#pk': 'pk' },
            ExpressionAttributeValues: { ':notes': { S: notes } },
            ReturnValues: 'ALL_NEW',
          })
        );
        return { ok: true, release: out.Attributes ? fromItem(out.Attributes) : null };
      } catch (cause) {
        if (nameOf(cause) === 'ConditionalCheckFailedException') return { ok: false, reason: 'not_found' };
        throw failure('UpdateItem', cause);
      }
    },

    async getToken(sk) {
      try {
        const out = await dynamo.send(
          new GetItemCommand({
            TableName: stateTable,
            Key: { pk: { S: TOKEN_PK }, sk: { S: sk } },
            ConsistentRead: true,
          })
        );
        return out.Item === undefined || out.Item === null ? null : fromItem(out.Item);
      } catch (cause) {
        throw failure('GetItem', cause);
      }
    },

    async listTokens(ownerSub) {
      const items = [];
      let start;
      try {
        for (let pages = 0; pages < MAX_PAGES; pages += 1) {
          // The filter is applied by DynamoDB, so other people's items never leave the table.
          const out = await dynamo.send(
            new QueryCommand({
              TableName: stateTable,
              KeyConditionExpression: '#pk = :pk',
              FilterExpression: '#owner = :owner',
              ExpressionAttributeNames: { '#pk': 'pk', '#owner': 'ownerSub' },
              ExpressionAttributeValues: { ':pk': { S: TOKEN_PK }, ':owner': { S: ownerSub } },
              ConsistentRead: true,
              ExclusiveStartKey: start,
            })
          );
          for (const item of out.Items ?? []) items.push(fromItem(item));
          if (out.LastEvaluatedKey === undefined || out.LastEvaluatedKey === null) return items;
          start = out.LastEvaluatedKey;
        }
      } catch (cause) {
        throw failure('Query', cause);
      }
      throw failure('Query', new Error(`more than ${MAX_PAGES} pages`), 'failed');
    },

    async putToken({ sk, token }) {
      const item = toItem({ ...token, pk: TOKEN_PK, sk });
      try {
        await dynamo.send(
          new PutItemCommand({
            TableName: stateTable,
            Item: item,
            ConditionExpression: 'attribute_not_exists(#pk)',
            ExpressionAttributeNames: { '#pk': 'pk' },
          })
        );
        return { ok: true };
      } catch (cause) {
        if (nameOf(cause) === 'ConditionalCheckFailedException') return { ok: false, reason: 'exists' };
        throw failure('PutItem', cause);
      }
    },

    async markTokenRevoked({ sk, ownerSub, at }) {
      try {
        const out = await dynamo.send(
          new UpdateItemCommand({
            TableName: stateTable,
            Key: { pk: { S: TOKEN_PK }, sk: { S: sk } },
            UpdateExpression: 'SET #revokedAt = :at',
            // Only the owner's token, and only once. False for an item that does not exist, too.
            ConditionExpression: '#owner = :owner AND attribute_type(#revokedAt, :null)',
            ExpressionAttributeNames: { '#owner': 'ownerSub', '#revokedAt': 'revokedAt' },
            ExpressionAttributeValues: { ':owner': { S: ownerSub }, ':null': { S: 'NULL' }, ':at': { S: at } },
            ReturnValues: 'ALL_NEW',
          })
        );
        return { ok: true, token: out.Attributes ? fromItem(out.Attributes) : null };
      } catch (cause) {
        if (nameOf(cause) === 'ConditionalCheckFailedException') return { ok: false, reason: 'not_active' };
        throw failure('UpdateItem', cause);
      }
    },

    async putAudit(item) {
      const stored = toItem({ ...item, pk: AUDIT_PK });
      try {
        await dynamo.send(
          new PutItemCommand({
            TableName: auditTable,
            Item: stored,
            ConditionExpression: 'attribute_not_exists(#pk)',
            ExpressionAttributeNames: { '#pk': 'pk' },
          })
        );
        return { ok: true };
      } catch (cause) {
        if (nameOf(cause) === 'ConditionalCheckFailedException') return { ok: false, reason: 'exists' };
        throw failure('PutItem', cause);
      }
    },

    async queryAudit({ before, after = null, limit, partition = AUDIT_PK }) {
      if (!AUDIT_PKS.includes(partition)) throw new TypeError('partition must be AUD or CUS');
      try {
        return await queryDescending(auditTable, partition, { before: before ?? null, after: after ?? null, limit });
      } catch (cause) {
        throw failure('Query', cause);
      }
    },

    async searchAudit({
      low,
      high,
      before = null,
      actions = null,
      outcomes = null,
      text = null,
      limit,
      budget,
      partition = AUDIT_PK,
    }) {
      if (!Number.isInteger(limit) || limit < 1 || !Number.isInteger(budget) || budget < 1) {
        throw new TypeError('limit and budget must be positive integers');
      }
      if (!AUDIT_PKS.includes(partition)) throw new TypeError('partition must be AUD or CUS');
      const names = { '#pk': 'pk', '#sk': 'sk' };
      const values = { ':pk': { S: partition }, ':low': { S: low }, ':high': { S: high } };
      const filters = [];
      for (const [attribute, prefix, wanted] of [
        ['action', 'a', actions],
        ['outcome', 'o', outcomes],
      ]) {
        if (wanted === null) continue;
        names[`#${attribute}`] = attribute;
        wanted.forEach((value, index) => {
          values[`:${prefix}${index}`] = { S: value };
        });
        filters.push(`#${attribute} IN (${wanted.map((_, index) => `:${prefix}${index}`).join(', ')})`);
      }
      if (text !== null) filters.push(searchFilter(text, ['target', 'actor.email', 'requestId'], names, values));
      const items = [];
      let read = 0;
      let start;
      try {
        for (let pages = 0; pages < MAX_PAGES; pages += 1) {
          const input = {
            TableName: auditTable,
            KeyConditionExpression: '#pk = :pk AND #sk BETWEEN :low AND :high',
            ExpressionAttributeNames: names,
            ExpressionAttributeValues: values,
            ScanIndexForward: false,
            ConsistentRead: true,
            ExclusiveStartKey: start,
            // With a filter, DynamoDB's Limit counts the items it reads: the budget, not the page.
            Limit: budget - read,
          };
          if (filters.length > 0) input.FilterExpression = filters.join(' AND ');
          const out = await dynamo.send(new QueryCommand(input));
          read += out.ScannedCount ?? (out.Items ?? []).length;
          for (const item of out.Items ?? []) {
            if (before !== null && item.sk?.S === before) continue;
            items.push(fromItem(item));
          }
          const last = out.LastEvaluatedKey?.sk?.S ?? null;
          if (items.length > limit || last === null) return { items: items.slice(0, limit + 1), read, next: null };
          if (read >= budget) return { items, read, next: last };
          start = out.LastEvaluatedKey;
        }
      } catch (cause) {
        throw failure('Query', cause);
      }
      throw failure('Query', new Error(`more than ${MAX_PAGES} pages`));
    },

    async queryEvents({ thing, low, high, kinds = null, tags = null, text = null, level = null, limit }) {
      if (kinds !== null && (!Array.isArray(kinds) || kinds.length === 0 || kinds.length > MAX_KINDS)) {
        throw new TypeError('kinds must be null or a list of 1 to 16 kinds');
      }
      if (tags !== null && (!Array.isArray(tags) || tags.length === 0 || tags.length > MAX_KINDS)) {
        throw new TypeError('tags must be null or a list of 1 to 16 tags');
      }
      try {
        return await queryEventTable(dynamo, eventsTable, {
          thing,
          low,
          high,
          kinds,
          tags,
          text,
          level,
          limit,
          forward: false,
        });
      } catch (cause) {
        throw failure('Query', cause);
      }
    },

    async querySamples({ thing, low, high }) {
      try {
        return await queryEventTable(dynamo, eventsTable, { thing, low, high, forward: true });
      } catch (cause) {
        throw failure('Query', cause);
      }
    },

    async queryUpdateFacts(thing) {
      const items = [];
      let start;
      try {
        for (let pages = 0; pages < MAX_PAGES; pages += 1) {
          const out = await dynamo.send(
            new QueryCommand({
              TableName: eventsTable,
              KeyConditionExpression: '#pk = :pk',
              ExpressionAttributeNames: { '#pk': 'pk' },
              ExpressionAttributeValues: { ':pk': { S: factPartition(thing) } },
              ConsistentRead: true,
              ExclusiveStartKey: start,
            })
          );
          for (const item of out.Items ?? []) items.push(fromItem(item));
          if (out.LastEvaluatedKey === undefined || out.LastEvaluatedKey === null) return items;
          start = out.LastEvaluatedKey;
        }
      } catch (cause) {
        throw failure('Query', cause);
      }
      throw failure('Query', new Error(`more than ${MAX_PAGES} pages`));
    },

    async putUpdateFact(item) {
      return putFact(dynamo, eventsTable, item);
    },

    async getUser(sub) {
      try {
        const out = await cognito.send(new AdminGetUserCommand({ UserPoolId: userPoolId, Username: sub }));
        const attribute = (name) => (out.UserAttributes ?? []).find((entry) => entry?.Name === name)?.Value;
        const email = attribute('email');
        return {
          enabled: out.Enabled === true,
          status: typeof out.UserStatus === 'string' ? out.UserStatus : '',
          email: typeof email === 'string' ? email : '',
          name: accountName(attribute('given_name'), attribute('name')),
        };
      } catch (cause) {
        if (nameOf(cause) === 'UserNotFoundException') return null;
        throw failure('AdminGetUser', cause);
      }
    },

    async listUserGroups(sub) {
      try {
        return await everyPage('AdminListGroupsForUser', async (NextToken) => {
          const out = await cognito.send(
            new AdminListGroupsForUserCommand({
              UserPoolId: userPoolId,
              Username: sub,
              Limit: GROUP_PAGE_SIZE,
              NextToken,
            })
          );
          const items = (out.Groups ?? []).map((group) => group?.GroupName).filter((name) => typeof name === 'string');
          return { items, next: out.NextToken };
        });
      } catch (cause) {
        if (nameOf(cause) === 'UserNotFoundException') return [];
        throw nameOf(cause) === 'AwsError' ? cause : failure('AdminListGroupsForUser', cause);
      }
    },

    // The fleet: board types, groups, staged rollouts, sightings (see the top of this file).

    async describeThing(thing) {
      let out;
      try {
        out = await iot.send(new DescribeThingCommand({ thingName: thing }));
      } catch (cause) {
        if (nameOf(cause) === 'ResourceNotFoundException') return null;
        throw failure('DescribeThing', cause);
      }
      const attributes = {};
      for (const [name, value] of Object.entries(out?.attributes ?? {})) {
        if (typeof value === 'string') attributes[name] = value;
      }
      return { attributes };
    },

    async getFleetItem({ pk, sk }) {
      fleetPartition(pk);
      try {
        const out = await dynamo.send(
          new GetItemCommand({
            TableName: stateTable,
            Key: { pk: { S: pk }, sk: { S: sk } },
            ConsistentRead: true,
          })
        );
        return out.Item === undefined || out.Item === null ? null : fromItem(out.Item);
      } catch (cause) {
        throw failure('GetItem', cause);
      }
    },

    async listFleetItems(pk, { limit = Infinity } = {}) {
      fleetPartition(pk);
      try {
        return await queryDescending(stateTable, pk, { limit });
      } catch (cause) {
        throw failure('Query', cause);
      }
    },

    async putFleetItem({ pk, sk, item, replace = false }) {
      fleetPartition(pk);
      const stored = toItem({ ...item, pk, sk });
      try {
        await dynamo.send(
          new PutItemCommand({
            TableName: stateTable,
            Item: stored,
            ...(replace
              ? {}
              : { ConditionExpression: 'attribute_not_exists(#pk)', ExpressionAttributeNames: { '#pk': 'pk' } }),
          })
        );
        return { ok: true };
      } catch (cause) {
        if (nameOf(cause) === 'ConditionalCheckFailedException') return { ok: false, reason: 'exists' };
        throw failure('PutItem', cause);
      }
    },

    async updateFleetItem({ pk, sk, rev, set }) {
      fleetPartition(pk);
      const names = { '#rev': 'rev' };
      const values = { ':rev': { N: String(rev) }, ':next': { N: String(rev + 1) } };
      const parts = [];
      Object.entries(set).forEach(([field, value], index) => {
        if (field === 'pk' || field === 'sk' || field === 'rev') throw new TypeError(`${field} cannot be set`);
        names[`#f${index}`] = field;
        values[`:v${index}`] = toAttribute(value);
        parts.push(`#f${index} = :v${index}`);
      });
      parts.push('#rev = :next');
      try {
        const out = await dynamo.send(
          new UpdateItemCommand({
            TableName: stateTable,
            Key: { pk: { S: pk }, sk: { S: sk } },
            UpdateExpression: `SET ${parts.join(', ')}`,
            // False for an item that does not exist, too.
            ConditionExpression: '#rev = :rev',
            ExpressionAttributeNames: names,
            ExpressionAttributeValues: values,
            ReturnValues: 'ALL_NEW',
          })
        );
        return { ok: true, item: out.Attributes ? fromItem(out.Attributes) : null };
      } catch (cause) {
        if (nameOf(cause) === 'ConditionalCheckFailedException') return { ok: false, reason: 'changed' };
        throw failure('UpdateItem', cause);
      }
    },
  });
}

/** Refuse a partition that is not one of the fleet's. */
function fleetPartition(pk) {
  if (!FLEET_PKS.includes(pk)) throw new TypeError(`${String(pk)} is not a partition of the fleet`);
}

/**
 * The recorder's adapter: one DynamoDB client, and only PutItem on the events table.
 *
 * @param {Record<string, string|undefined>} env  the Lambda environment
 */
export function createEventStore(env) {
  const region = required(env, 'AWS_REGION');
  const table = required(env, 'EVENTS_TABLE');
  const dynamo = new DynamoDBClient(clientSettings(region));
  return Object.freeze({
    async putUpdateFact(item) {
      return putFact(dynamo, table, item);
    },

    async putEvent(item) {
      try {
        await dynamo.send(new PutItemCommand({ TableName: table, Item: toItem(item) }));
      } catch (cause) {
        throw failure('PutItem', cause);
      }
    },

    async claimLine({ pk, sk, at, ttl }) {
      try {
        await dynamo.send(
          new PutItemCommand({
            TableName: table,
            Item: toItem({ pk, sk, at, ttl }),
            // Nobody's yet; this very line again (Lambda's retry); or another life of the board,
            // which counts its boots from 1 again after a factory reset.
            ConditionExpression: 'attribute_not_exists(#sk) OR #at = :at OR #at < :low OR #at > :high',
            ExpressionAttributeNames: { '#sk': 'sk', '#at': 'at' },
            ExpressionAttributeValues: {
              ':at': { N: String(at) },
              ':low': { N: String(at - SAME_LINE_MS) },
              ':high': { N: String(at + SAME_LINE_MS) },
            },
          })
        );
        return { ok: true };
      } catch (cause) {
        if (nameOf(cause) === 'ConditionalCheckFailedException') return { ok: false, reason: 'same_line' };
        throw failure('PutItem', cause);
      }
    },
  });
}

// For the customer site's adapters (customer/aws.mjs), so that they talk to AWS the same way.
export { clientSettings, everyPage, failure, fromItem, millis, nameOf, queryEventTable, required, statusOf, toItem };
