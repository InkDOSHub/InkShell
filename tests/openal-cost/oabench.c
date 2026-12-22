/* OpenAL Soft software-mixer cost: CPU ms per second of audio, rendered through a loopback device (no sound card, no waiting).
 * usage: oabench [seconds] [case,case...]; one line per case: O <case> <cpu ms per audio second> */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <time.h>
#include <AL/al.h>
#include <AL/alc.h>
#include <AL/alext.h>
#include <AL/efx.h>
static double cpu(void) { struct timespec t; clock_gettime(CLOCK_PROCESS_CPUTIME_ID, &t); return t.tv_sec * 1e3 + t.tv_nsec / 1e6; }
#define P(T, n) T n = (T)alGetProcAddress(#n)
static const char *only;
static void one(const char *name, int nsrc, int reverb, int type, double secs)
{
	if (only) { size_t k = strlen(name); const char *q = only; while ((q = strstr(q, name)) && !((q == only || q[-1] == ',') && (q[k] == ',' || !q[k]))) q++; if (!q) return; }
	LPALCLOOPBACKOPENDEVICESOFT open = (LPALCLOOPBACKOPENDEVICESOFT)alcGetProcAddress(NULL, "alcLoopbackOpenDeviceSOFT");
	LPALCRENDERSAMPLESSOFT render = (LPALCRENDERSAMPLESSOFT)alcGetProcAddress(NULL, "alcRenderSamplesSOFT");
	ALCint at[] = { ALC_FORMAT_CHANNELS_SOFT, ALC_STEREO_SOFT, ALC_FORMAT_TYPE_SOFT, type, ALC_FREQUENCY, 48000, 0 };
	static short out[2 * 1024 * 2 * 2]; static short pcm[22050]; ALuint buf, src[64], slot = 0, fx = 0;
	ALCdevice *d = open(NULL); ALCcontext *c = alcCreateContext(d, at); alcMakeContextCurrent(c);
	P(LPALGENEFFECTS, alGenEffects); P(LPALEFFECTI, alEffecti); P(LPALGENAUXILIARYEFFECTSLOTS, alGenAuxiliaryEffectSlots); P(LPALAUXILIARYEFFECTSLOTI, alAuxiliaryEffectSloti);
	for (int i = 0; i < 22050; i++) pcm[i] = (short)(3000 * sin(i * 0.0627) + (rand() % 2000));
	alGenBuffers(1, &buf); alBufferData(buf, AL_FORMAT_MONO16, pcm, sizeof pcm, 22050);
	if (reverb) { alGenEffects(1, &fx); alEffecti(fx, AL_EFFECT_TYPE, AL_EFFECT_EAXREVERB); alGenAuxiliaryEffectSlots(1, &slot); alAuxiliaryEffectSloti(slot, AL_EFFECTSLOT_EFFECT, fx); }
	if (nsrc) alGenSources(nsrc, src);
	for (int i = 0; i < nsrc; i++) {
		alSourcei(src[i], AL_BUFFER, buf); alSourcei(src[i], AL_LOOPING, AL_TRUE); alSource3f(src[i], AL_POSITION, i % 7 - 3, 0, i % 5 - 2);
		alSourcef(src[i], AL_GAIN, 0.2f); alSourcef(src[i], AL_PITCH, 0.9f + 0.01f * i);
		if (reverb) alSource3i(src[i], AL_AUXILIARY_SEND_FILTER, slot, 0, 0);
		alSourcePlay(src[i]);
	}
	for (int i = 0; i < 8; i++) render(d, out, 1024); /* warm-up (the JIT too) */
	int blocks = (int)(secs * 48000 / 1024); double t = cpu(); unsigned h = 0; long pw = 0;
	for (int i = 0; i < blocks; i++) { render(d, out, 1024); if (type == ALC_SHORT_SOFT) for (int k = 0; k < 2048; k++) { h = h * 31 + (unsigned short)out[k]; pw += abs(out[k]); } }
	t = cpu() - t;
	printf("O %s %.2f err=%x hash=%08x mean=%ld\n", name, t / (blocks * 1024 / 48000.0), alGetError() | alcGetError(d), h, pw / (blocks * 2048L)); fflush(stdout);
	alcMakeContextCurrent(NULL); alcDestroyContext(c); alcCloseDevice(d);
}
int main(int n, char **v)
{
	double s = n > 1 ? atof(v[1]) : 2; only = n > 2 ? v[2] : NULL;
	one("idle", 0, 0, ALC_SHORT_SOFT, s); one("idle-float", 0, 0, ALC_FLOAT_SOFT, s); one("src8", 8, 0, ALC_SHORT_SOFT, s); one("src32", 32, 0, ALC_SHORT_SOFT, s);
	one("reverb", 0, 1, ALC_SHORT_SOFT, s); one("src8+reverb", 8, 1, ALC_SHORT_SOFT, s); one("src32+reverb", 32, 1, ALC_SHORT_SOFT, s);
	return 0;
}
