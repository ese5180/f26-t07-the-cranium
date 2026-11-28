/* Our own hourly heartbeat line: see heartbeat_line.h. */

#include "heartbeat_line.h"

#include <stdio.h>

int heartbeat_line(char *buf, size_t len, const struct heartbeat_value values[HB_METRICS],
		   uint32_t unsigned_mask)
{
	int used = snprintf(buf, len, "%u ", (unsigned int)HEARTBEAT_LINE_FORMAT);

	for (size_t i = 0; i < HB_METRICS && used > 0 && (size_t)used < len; i++) {
		const char *comma = i == 0 ? "" : ",";

		if (!values[i].set) {
			used += snprintf(buf + used, len - (size_t)used, "%s", comma);
		} else if (unsigned_mask & (1u << i)) {
			used += snprintf(buf + used, len - (size_t)used, "%s%lu", comma,
					 (unsigned long)(uint32_t)values[i].value);
		} else {
			used += snprintf(buf + used, len - (size_t)used, "%s%ld", comma,
					 (long)values[i].value);
		}
	}
	return (used > 0 && (size_t)used < len) ? used : -1;
}
