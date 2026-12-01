/*
 * Our own diagnostics, from 1.22.4 (docs/memfault.md, "Our own crash record and heartbeat"): the default
 * build's, with no Memfault code. A build with Memfault (firmware/app/memfault.conf) has neither.
 *
 *   own_crash.c      CONFIG_APP_OWN_CRASH_RECORD: Zephyr's fatal error hook fills crash_record.h's record
 *                    in RAM that outlives the reset; the boot diary's report sends it.
 *   own_heartbeat.c  CONFIG_APP_OWN_HEARTBEAT: the calls of mflt.h count what this firmware does, and once
 *                    an hour heartbeat_line.h's line goes to the board log.
 */

#ifndef OWN_H_
#define OWN_H_

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#if defined(CONFIG_APP_OWN_CRASH_RECORD)
/*
 * Our own record of the last crash as {"crash":{...}} (crash_record.h), for the diary's report. Returns its
 * length, 0 when there is none, or -1 if buf is too short.
 */
int own_crash_json(char *buf, size_t len);

/*
 * A crash before main() began the boot diary has no boot number (crash_record_number()). The diary,
 * when the next boot begins: whether the record is such a one, and then its number.
 */
bool own_crash_unnumbered(void);
bool own_crash_number(uint32_t boot);

/*
 * Whether there is a record that AWS IoT has not acknowledged yet, and, once it has (the diary's report),
 * that it is sent: from then on the next crash may take its place.
 */
bool own_crash_unsent(void);
void own_crash_sent(void);
#endif

#endif /* OWN_H_ */
