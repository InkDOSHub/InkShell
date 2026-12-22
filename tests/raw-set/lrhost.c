/* Item RAW-SET: a minimal libretro host, to run Alpine's unmodified emulator cores without a window and without a speed limit
   (RetroArch itself pulls 926 MB of packages). usage: lrhost core.so rom frames
   Runs the ROM for `frames` frames, pressing Start and the arrows on a fixed pattern, and prints an FNV-1a hash of every
   16th picture and of all the sound: the same hash in the guest and on native arm64 = the same work was done.
   Only the part of libretro.h it needs is declared here (own code, MIT like the rest of the repository). */
#include <dlfcn.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
struct gameinfo { const char *path; const void *data; size_t size; const char *meta; };
struct sysinfo { const char *name, *version, *ext; bool fullpath, noextract; };
struct logcb { void (*log)(int, const char *, ...); };
static uint64_t h = 14695981039346656037ull;
static unsigned frame, bpp = 2, shown, lastw, lasth;
static void mix(const void *p, size_t n) { const uint8_t *b = p; while (n--) h = (h ^ *b++) * 1099511628211ull; }
static void lognone(int l, const char *f, ...) { (void)l; (void)f; }
static bool env(unsigned cmd, void *d) {
  switch (cmd & 0xffff) {
    case 10: bpp = *(int *)d == 1 ? 4 : 2; return true;                 /* SET_PIXEL_FORMAT */
    case 9: case 31: *(const char **)d = "/tmp"; return true;           /* system and save folders */
    case 27: ((struct logcb *)d)->log = lognone; return true;           /* log interface */
    case 3: *(bool *)d = true; return true;                             /* a frame may be repeated */
    case 17: *(bool *)d = false; return true;                           /* options changed: never */
    default: return false;
  }
}
static void video(const void *d, unsigned w, unsigned ht, size_t pitch) {
  lastw = w; lasth = ht;
  if (!d || frame % 16) return;
  shown++;
  for (unsigned y = 0; y < ht; y++) mix((const char *)d + y * pitch, (size_t)w * bpp);
}
static void sample(int16_t l, int16_t r) { mix(&l, 2); mix(&r, 2); }
static size_t batch(const int16_t *d, size_t n) { mix(d, n * 4); return n; }
static void poll(void) {}
static int16_t input(unsigned port, unsigned dev, unsigned idx, unsigned id) {
  (void)dev; (void)idx;
  if (port) return 0;
  unsigned t = frame / 20, k = t % 8;                                   /* 3 = Start, 8 = A, 4..7 = up down left right */
  if (id > 15 || frame % 20 > 5) return 0;
  return k == 0 ? id == 3 : k == 4 ? id == 8 : id == 4 + (t * 7 + t / 8) % 4;
}
#define SYM(t, n) t n = (t)dlsym(so, "retro_" #n); if (!n) { fprintf(stderr, "no retro_" #n "\n"); return 2; }
typedef void (*fv)(void); typedef void (*fp)(void *); typedef bool (*fl)(const struct gameinfo *); typedef void (*fs)(struct sysinfo *);
int main(int c, char **v) {
  if (c != 4) return 2;
  void *so = dlopen(v[1], RTLD_NOW);
  if (!so) { fprintf(stderr, "%s\n", dlerror()); return 2; }
  SYM(fp, set_environment) SYM(fp, set_video_refresh) SYM(fp, set_audio_sample) SYM(fp, set_audio_sample_batch)
  SYM(fp, set_input_poll) SYM(fp, set_input_state) SYM(fv, init) SYM(fl, load_game) SYM(fv, run) SYM(fs, get_system_info)
  set_environment((void *)env); set_video_refresh((void *)video); set_audio_sample((void *)sample);
  set_audio_sample_batch((void *)batch); set_input_poll((void *)poll); set_input_state((void *)input);
  init();
  struct sysinfo si = { 0 }; get_system_info(&si);
  FILE *f = fopen(v[2], "rb"); if (!f) { perror(v[2]); return 2; }
  fseek(f, 0, SEEK_END); long n = ftell(f); rewind(f);
  void *rom = malloc(n); if (fread(rom, 1, n, f) != (size_t)n) return 2;
  fclose(f);
  struct gameinfo g = { v[2], rom, n, "" };
  if (!load_game(&g)) { fprintf(stderr, "load_game failed\n"); return 2; }
  unsigned frames = atoi(v[3]);
  for (frame = 0; frame < frames; frame++) run();
  printf("%s %s: %u frames, %u hashed, %ux%u, hash %016llx\n", si.name, si.version, frames, shown, lastw, lasth, (unsigned long long)h);
  fflush(stdout); _Exit(shown ? 0 : 3);
}
