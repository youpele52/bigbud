#define _POSIX_C_SOURCE 200809L
#include "voiceDelivery.h"

#include <dlfcn.h>
#include <limits.h>
#include <poll.h>
#include <stdbool.h>
#include <string.h>
#include <strings.h>
#include <unistd.h>

// A short-lived X11/Wayland clipboard owner cannot preserve arbitrary formats
// after exit.
typedef void *Object;
typedef void **Error;

static void *atspi_library;
static int (*initialize)(void);
static void (*timeout_ms)(int, int);
static Object (*desktop)(int);
static int (*children)(Object, Error);
static Object (*child)(Object, int, Error);
static Object (*states)(Object);
static int (*contains)(Object, int);
static int (*role)(Object, Error);
static Object (*attributes)(Object, Error);
static const char *(*lookup)(Object, const char *);
static void (*release_attributes)(Object);
static Object (*get_text)(Object);
static Object (*get_editable)(Object);
static int (*selections)(Object, Error);
static int (*caret)(Object, Error);
static int (*insert_text)(Object, int, const char *, int, Error);
static void (*unref)(Object);
static void (*invalidate)(Object);
static int (*iterate)(Object, int);

static Object initial_window;
static Object initial_field;
static char staged_text[65537];
static size_t staged_length;
static bool loaded;
static bool staged;
static bool posted;
static bool post_succeeded;
static bool secure;
static int remaining;

enum {
  ACTIVE = 1,
  DEFUNCT = 6,
  EDITABLE = 7,
  ENABLED = 8,
  FOCUSED = 12,
  SHOWING = 25,
  STALE = 27,
  READ_ONLY = 43,
  PASSWORD = 40,
  TEXT = 61,
  ENTRY = 79
};

static bool load(void) {
  if (loaded)
    return true;
  atspi_library = dlopen("libatspi.so.0", RTLD_NOW | RTLD_LOCAL);
  if (!atspi_library)
    return false;
#define BIND(function, symbol)                                                 \
  do {                                                                         \
    *(void **)(&function) = dlsym(atspi_library, #symbol);                     \
    if (!function)                                                             \
      return false;                                                            \
  } while (0)
  BIND(initialize, atspi_init);
  BIND(timeout_ms, atspi_set_timeout);
  BIND(desktop, atspi_get_desktop);
  BIND(children, atspi_accessible_get_child_count);
  BIND(child, atspi_accessible_get_child_at_index);
  BIND(states, atspi_accessible_get_state_set);
  BIND(contains, atspi_state_set_contains);
  BIND(role, atspi_accessible_get_role);
  BIND(attributes, atspi_accessible_get_attributes);
  BIND(lookup, g_hash_table_lookup);
  BIND(release_attributes, g_hash_table_unref);
  BIND(get_text, atspi_accessible_get_text_iface);
  BIND(get_editable, atspi_accessible_get_editable_text_iface);
  BIND(selections, atspi_text_get_n_selections);
  BIND(caret, atspi_text_get_caret_offset);
  BIND(insert_text, atspi_editable_text_insert_text);
  BIND(unref, g_object_unref);
  BIND(invalidate, atspi_accessible_clear_cache);
  BIND(iterate, g_main_context_iteration);
#undef BIND
  loaded = initialize() == 0;
  if (loaded)
    timeout_ms(150, 300);
  return loaded;
}

static bool has_state(Object object, int state) {
  Object set = states(object);
  if (!set)
    return false;
  bool result = contains(set, state) != 0;
  unref(set);
  return result;
}

static bool protected_field(Object field, int kind) {
  if (kind == PASSWORD)
    return true;
  if (kind != TEXT && kind != ENTRY)
    return false;
  // Chromium exposes HTML input type separately from the AT-SPI role.
  Object attrs = attributes(field, NULL);
  if (!attrs)
    return true;
  const char *type = lookup(attrs, "text-input-type");
  const char *protected_value = lookup(attrs, "protected");
  bool blocked = (type && !strcasecmp(type, "password")) ||
                 (protected_value && !strcasecmp(protected_value, "true"));
  release_attributes(attrs);
  return blocked;
}

static bool usable_editable(Object field) {
  int kind = role(field, NULL);
  if (protected_field(field, kind)) {
    secure = true;
    return false;
  }
  return (kind == TEXT || kind == ENTRY) && has_state(field, EDITABLE) &&
         has_state(field, ENABLED) && has_state(field, SHOWING) &&
         !has_state(field, DEFUNCT) && !has_state(field, STALE) &&
         !has_state(field, READ_ONLY);
}

static Object find_active_window(Object root) {
  int applications = children(root, NULL);
  for (int i = 0; i < applications && remaining > 0; ++i) {
    --remaining;
    Object application = child(root, i, NULL);
    if (!application)
      continue;
    int windows = children(application, NULL);
    for (int j = 0; j < windows && remaining > 0; ++j) {
      --remaining;
      Object window = child(application, j, NULL);
      if (!window)
        continue;
      if (has_state(window, ACTIVE)) {
        unref(application);
        return window;
      }
      unref(window);
    }
    unref(application);
  }
  return NULL;
}

static Object find_focused(Object node, int depth) {
  if (depth > 24 || remaining <= 0 || secure)
    return NULL;
  int count = children(node, NULL);
  for (int i = 0; i < count && remaining > 0 && !secure; ++i) {
    --remaining;
    Object item = child(node, i, NULL);
    if (!item)
      continue;
    if (has_state(item, FOCUSED) && usable_editable(item))
      return item;
    Object found = find_focused(item, depth + 1);
    unref(item);
    if (found)
      return found;
  }
  return NULL;
}

static void pump_events(void) {
  for (int i = 0; i < 16 && iterate(NULL, 0); ++i) {
  }
}

static bool window_is_front(void) {
  if (!initial_window)
    return false;
  pump_events();
  invalidate(initial_window);
  return has_state(initial_window, ACTIVE) &&
         !has_state(initial_window, DEFUNCT) &&
         !has_state(initial_window, STALE);
}

int32_t voice_capture(void) {
  if (!load())
    return 0;
  if (initial_window) {
    unref(initial_window);
    initial_window = NULL;
  }
  if (initial_field) {
    unref(initial_field);
    initial_field = NULL;
  }
  secure = false;
  remaining = 1800;
  Object root = desktop(0);
  if (!root)
    return 0;
  initial_window = find_active_window(root);
  unref(root);
  if (!initial_window)
    return secure ? -1 : 0;
  if (!window_is_front())
    return 0;
  remaining = 1800;
  initial_field = find_focused(initial_window, 0);
  if (!initial_field)
    return secure ? -1 : 0;
  return 1;
}

int32_t voice_watch(void) {
  if (!initial_window || !initial_field || !window_is_front())
    return 0;
  invalidate(initial_field);
  if (protected_field(initial_field, role(initial_field, NULL))) {
    secure = true;
    return -1;
  }
  return 1;
}

int32_t voice_wait_input(uint32_t ms) {
  struct pollfd input = {.fd = STDIN_FILENO, .events = POLLIN};
  int timeout = ms > (uint32_t)INT_MAX ? INT_MAX : (int)ms;
  int result = poll(&input, 1, timeout);
  if (result == 0)
    return 0;
  if (result < 0)
    return -1;
  if (input.revents & POLLIN)
    return 1;
  return -1;
}

int32_t voice_wait_read(uint32_t minimum, uint32_t maximum) {
  // AT-SPI acknowledges the edit synchronously.
  return post_succeeded && minimum <= maximum;
}

int32_t voice_check(void) {
  int32_t watched = voice_watch();
  if (watched != 1)
    return watched;
  if (!has_state(initial_field, FOCUSED) || !usable_editable(initial_field))
    return secure ? -1 : 0;
  Object text = get_text(initial_field);
  Object editable = get_editable(initial_field);
  int position = -1;
  if (text && editable && selections(text, NULL) == 0)
    position = caret(text, NULL);
  if (editable)
    unref(editable);
  if (text)
    unref(text);
  return position >= 0 && window_is_front() ? 1 : 0;
}

int32_t voice_stage(const uint8_t *bytes, size_t length) {
  if (posted)
    return 0;
  staged = false;
  staged_length = 0;
  if (!bytes || length == 0 || length >= sizeof(staged_text))
    return 0;
  memcpy(staged_text, bytes, length);
  staged_text[length] = '\0';
  staged_length = length;
  staged = true;
  posted = false;
  post_succeeded = false;
  return 1;
}

int32_t voice_post(void) {
  if (!staged || posted)
    return 0;
  int32_t checked = voice_check();
  if (checked != 1)
    return checked;

  // Mark before making the one insertion attempt; a lost reply must never
  // cause text to be replayed into the field.
  posted = true;
  Object text = get_text(initial_field);
  Object editable = get_editable(initial_field);
  int position = -1;
  if (has_state(initial_field, FOCUSED) && usable_editable(initial_field) &&
      text && editable && selections(text, NULL) == 0)
    position = caret(text, NULL);
  int result = 0;
  if (position >= 0 && voice_watch() == 1 &&
      has_state(initial_field, FOCUSED) && voice_wait_input(0) == 0)
    result =
        insert_text(editable, position, staged_text, (int)staged_length, NULL);
  if (editable)
    unref(editable);
  if (text)
    unref(text);
  post_succeeded = result != 0;
  return post_succeeded ? 1 : secure ? -1 : 0;
}

int32_t voice_restore(void) {
  staged = false;
  staged_length = 0;
  posted = false;
  post_succeeded = false;
  memset(staged_text, 0, sizeof(staged_text));
  if (initial_window) {
    unref(initial_window);
    initial_window = NULL;
  }
  if (initial_field) {
    unref(initial_field);
    initial_field = NULL;
  }
  secure = false;
  return 1;
}

int main(void) {
  int32_t result = voice_delivery_run();
  voice_restore();
  if (atspi_library)
    dlclose(atspi_library);
  return (int)result;
}
