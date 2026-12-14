#include <dlfcn.h>
#include <poll.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

// AT-SPI is optional. Systems without a desktop accessibility bus remain
// copy-only.
typedef void *Object;
typedef void **Error;
static int (*initialize)(void);
static void (*timeout_ms)(int, int);
static Object (*desktop)(int);
static int (*children)(Object, Error);
static Object (*child)(Object, int, Error);
static Object (*states)(Object);
static Object (*parent)(Object, Error);
static int (*contains)(Object, int);
static int (*role)(Object, Error);
static Object (*get_text)(Object);
static Object (*get_editable)(Object);
static int (*selections)(Object, Error);
static int (*caret)(Object, Error);
static int (*insert_text)(Object, int, const char *, int, Error);
static void (*unref)(Object);
static void (*invalidate)(Object);
static int (*iterate)(Object, int);
static int (*valid_utf8)(const char *, ssize_t, const char **);
static bool load(void) {
  void *lib = dlopen("libatspi.so.0", RTLD_NOW | RTLD_LOCAL);
  if (!lib)
    return false;
#define BIND(fn, sym)                                                          \
  if (!(fn = dlsym(lib, #sym)))                                                \
  return false
  BIND(initialize, atspi_init);
  BIND(timeout_ms, atspi_set_timeout);
  BIND(desktop, atspi_get_desktop);
  BIND(children, atspi_accessible_get_child_count);
  BIND(child, atspi_accessible_get_child_at_index);
  BIND(states, atspi_accessible_get_state_set);
  BIND(parent, atspi_accessible_get_parent);
  BIND(contains, atspi_state_set_contains);
  BIND(role, atspi_accessible_get_role);
  BIND(get_text, atspi_accessible_get_text_iface);
  BIND(get_editable, atspi_accessible_get_editable_text_iface);
  BIND(caret, atspi_text_get_caret_offset);
  BIND(selections, atspi_text_get_n_selections);
  BIND(insert_text, atspi_editable_text_insert_text);
  BIND(unref, g_object_unref);
  BIND(invalidate, atspi_accessible_clear_cache);
  BIND(iterate, g_main_context_iteration);
  BIND(valid_utf8, g_utf8_validate);
#undef BIND
  return initialize() == 0;
}

enum {
  ACTIVE = 1,
  DEFUNCT = 6,
  EDITABLE = 7,
  ENABLED = 8,
  FOCUSED = 12,
  SHOWING = 25,
  STALE = 27
};
enum { PASSWORD = 40, TEXT = 61, ENTRY = 79 };
static bool secure = false;
static Object field = NULL, window = NULL;
static int remaining = 1800;
static bool has(Object obj, int state) {
  Object set = states(obj);
  if (!set)
    return false;
  bool value = contains(set, state);
  unref(set);
  return value;
}
static bool editable(Object item) {
  int kind = role(item, NULL);
  if (kind == PASSWORD) {
    secure = true;
    return false;
  }
  return (kind == TEXT || kind == ENTRY) && has(item, EDITABLE) &&
         has(item, ENABLED) && has(item, SHOWING) && !has(item, DEFUNCT) &&
         !has(item, STALE);
}
static bool find_field(Object node, int depth) {
  if (depth > 32 || remaining <= 0)
    return false;
  int count = children(node, NULL);
  for (int i = 0; i < count && remaining > 0 && !secure; ++i) {
    --remaining;
    Object item = child(node, i, NULL);
    if (!item)
      continue;
    if (depth == 1 && !has(item, ACTIVE)) {
      unref(item);
      continue;
    }
    if (depth >= 2 && has(item, FOCUSED) && editable(item)) {
      field = item;
      return true;
    }
    if (!secure && find_field(item, depth + 1)) {
      if (depth == 1)
        window = item;
      else
        unref(item);
      return true;
    }
    unref(item);
  }
  return false;
}
static bool in_window(Object item) {
  Object current = item;
  for (int depth = 0; depth < 32; ++depth) {
    Object next = parent(current, NULL);
    if (current != item)
      unref(current);
    if (!next)
      return false;
    if (next == window) {
      unref(next);
      return true;
    }
    current = next;
  }
  if (current != item)
    unref(current);
  return false;
}
static int location(void) {
  for (int i = 0; i < 32 && iterate(NULL, 0); ++i) {
  }
  invalidate(field);
  if (!has(window, ACTIVE) || !has(field, FOCUSED) || !editable(field) ||
      !in_window(field))
    return -1;
  Object text = get_text(field);
  if (!text)
    return -1;
  int position = selections(text, NULL) == 0 ? caret(text, NULL) : -1;
  unref(text);
  return position;
}
static int report(const char *state) {
  puts(secure ? "secure" : state);
  fflush(stdout);
  return 0;
}
int main(void) {
  if (!load())
    return report("unavailable");
  timeout_ms(150, 300);
  Object root = desktop(0);
  if (!root || !find_field(root, 0) || !window || !field)
    return report("unavailable");
  Object edit = get_editable(field);
  int offset = location();
  if (!edit || offset < 0)
    return report("unavailable");
  report("ready-v1");
  struct pollfd input = {.fd = STDIN_FILENO, .events = POLLIN};
  char data[65541];
  size_t used = 0;
  for (;;) {
    int result = poll(&input, 1, 150);
    if (result < 0 || location() != offset)
      return report("lost");
    if (!result)
      continue;
    ssize_t received = read(STDIN_FILENO, data + used, sizeof(data) - used);
    if (received < 0)
      return report("lost");
    if (received == 0)
      break;
    used += (size_t)received;
    if (used > 65540)
      return report("lost");
  }
  if (used < 4 || location() != offset)
    return report("lost");
  size_t payload_size = ((size_t)(unsigned char)data[0] << 24) |
                        ((size_t)(unsigned char)data[1] << 16) |
                        ((size_t)(unsigned char)data[2] << 8) |
                        (size_t)(unsigned char)data[3];
  if (!payload_size || payload_size > 65536 || used != payload_size + 4 ||
      memchr(data + 4, 0, payload_size) ||
      !valid_utf8(data + 4, (ssize_t)payload_size, NULL))
    return report("lost");
  data[used] = '\0';
  return report(insert_text(edit, offset, data + 4, (int)payload_size, NULL)
                    ? "inserted"
                    : "uncertain");
}
