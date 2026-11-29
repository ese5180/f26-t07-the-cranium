/*
 * Golden image promotion, the application's part (from 1.19.3): a job carries a promotion record,
 * this answers it IN_PROGRESS, looks at the job once more after LAST_LOOK_SECONDS idle (from 1.19.5),
 * hands the record to the bootloader through external flash only if the job is still in progress, and
 * restarts; after the restart it reports what the bootloader made of it. A promotion whose
 * cancellation AWS IoT has applied by that look is not sealed. The bootloader does the checks that
 * count: firmware/README.md, "Golden image".
 *
 * Only with CONFIG_APP_GOLDEN_PROMOTE. All functions run on the main loop.
 */

#ifndef GOLDEN_PROMOTE_H_
#define GOLDEN_PROMOTE_H_

#include <stdbool.h>
#include <stddef.h>

#include "ota_job.h"

/* Reads the external flash once, for the report. */
void golden_promote_init(void);

/*
 * What the cloud lists as the next job, on an idle board: a golden_promote job, or, while
 * golden_promote_busy(), any job or NULL for none, which may be the answer to the last look. It answers
 * the job itself, and returns true when that answer ends the job.
 */
bool golden_promote_on_job(const struct ota_job *job);

/*
 * Once a second: the last look at the job once the board has been idle long enough, and the restart
 * on the first idle tick after the record is handed over.
 */
void golden_promote_on_tick(bool idle);

/* True from the IN_PROGRESS answer to the restart: no other job may start. */
bool golden_promote_busy(void);

/*
 * The shadow's "golden" object: {"version":"1.19.2+0","counter":1,"state":"sealed"}. version is null
 * before the first promotion on a board. state is "none", "pending" or the bootloader's last answer.
 */
int golden_promote_report(char *buf, size_t len);

#endif /* GOLDEN_PROMOTE_H_ */
