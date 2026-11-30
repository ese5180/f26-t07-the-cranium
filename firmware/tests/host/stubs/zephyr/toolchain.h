/* Host build: the toolchain helpers the firmware uses. */
#ifndef HOST_STUB_TOOLCHAIN_H_
#define HOST_STUB_TOOLCHAIN_H_

#define ARG_UNUSED(x)         (void)(x)
#define __printf_like(f, a)   __attribute__((format(printf, f, a)))
#define BUILD_ASSERT(cond, ...) _Static_assert(cond, "" __VA_ARGS__)
/* The text of what a macro stands for, as main.c writes a Kconfig number into its report. */
#define Z_STRINGIFY(x)        #x
#define STRINGIFY(s)          Z_STRINGIFY(s)

#endif
