#define main voice_helper_main
#include "voiceTarget.linux.c"
#undef main
#include <assert.h>

int32_t voice_delivery_run(void) { return 0; }

static const char *input_type;
static const char *protection;
static int kind;
static int field;
static int window;
static int releases;

static Object fixture_attributes(Object item, Error error) {
  (void)error;
  return item;
}
static const char *fixture_lookup(Object table, const char *key) {
  assert(table == &field);
  return !strcmp(key, "text-input-type") ? input_type : protection;
}
static void release(Object item) {
  assert(item == &field);
  ++releases;
}
static int fixture_role(Object item, Error error) {
  (void)error;
  assert(item == &field);
  return kind;
}
static int fixture_iterate(Object context, int blocking) {
  (void)context;
  (void)blocking;
  return 0;
}
static void noop(Object item) { (void)item; }
static Object identity(Object item) { return item; }
static int fixture_state(Object item, int state) {
  return (item == &window && state == ACTIVE) ||
         (item == &field && (state == EDITABLE || state == ENABLED ||
                             state == SHOWING || state == FOCUSED));
}
int main(void) {
  initial_window = &window;
  initial_field = &field;
  attributes = fixture_attributes;
  lookup = fixture_lookup;
  release_attributes = release;
  role = fixture_role;
  iterate = fixture_iterate;
  invalidate = noop;
  states = identity;
  contains = fixture_state;
  unref = noop;
  kind = ENTRY;
  input_type = "text";
  assert(usable_editable(&field));
  input_type = "password";
  assert(!usable_editable(&field));
  assert(voice_watch() == -1);
  assert(voice_check() == -1);
  kind = TEXT;
  input_type = NULL;
  protection = "true";
  assert(voice_watch() == -1);
  assert(voice_stage((const uint8_t *)"test", 4) == 1);
  assert(voice_post() == -1);
  assert(releases == 6);
  kind = PASSWORD;
  protection = NULL;
  assert(voice_check() == -1);
  assert(voice_restore() == 1);
}
