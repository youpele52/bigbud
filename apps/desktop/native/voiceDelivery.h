#pragma once
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

int32_t voice_delivery_run(void);
#ifndef __swift__
// 1 ready, 0 unavailable, -1 secure, -2 modifiers, -3 permission,
// -4 clipboard unavailable, -5 partial delivery, -6 blocked, -7 too long.
int32_t voice_capture(void);
int32_t voice_watch(void);
int32_t voice_wait_input(uint32_t ms);
int32_t voice_check(void);
int32_t voice_stage(const uint8_t *bytes, size_t length);
int32_t voice_post(void);
int32_t voice_restore(void);
#ifndef _WIN32
int32_t voice_wait_read(uint32_t minimum, uint32_t maximum);
#endif
#endif

#ifdef __cplusplus
}
#endif
