/* DX9 step 1 (item DX9): the smallest Direct3D 9 check. Opens a 256x256 window, creates a HAL device, clears to orange,
 * draws one fixed-function triangle (pre-transformed, vertex colour: WineD3D makes GLSL for it), reads the back buffer
 * back (GetRenderTargetData) and checks two pixels, then presents N frames and times them.
 * Prints one line: "d3d9 OK ..." or "d3d9 FAIL call=<first failing call> hr=0x...".
 * Build: x86_64-w64-mingw32-gcc -O1 -o d3d9clear64.exe d3d9clear.c -ld3d9 -lgdi32 (i686-w64-mingw32-gcc for 32-bit).
 * SPDX-License-Identifier: MIT */
#include <windows.h>
#include <d3d9.h>
#include <stdio.h>

#define W 256
#define H 256
#define FAIL(c, h) do { printf("d3d9 FAIL bits=%d call=%s hr=0x%08lx\n", (int)sizeof(void *) * 8, c, (unsigned long)(h)); fflush(stdout); return 1; } while (0)

struct vtx { float x, y, z, rhw; DWORD c; };

static LRESULT CALLBACK wp(HWND w, UINT m, WPARAM a, LPARAM b) { return DefWindowProcA(w, m, a, b); }

static HRESULT pixels(IDirect3DDevice9 *d, IDirect3DSurface9 *sys, DWORD *corner, DWORD *center)
{
	IDirect3DSurface9 *bb = NULL;
	D3DLOCKED_RECT lr;
	HRESULT h = IDirect3DDevice9_GetBackBuffer(d, 0, 0, D3DBACKBUFFER_TYPE_MONO, &bb);
	if (FAILED(h)) return h;
	h = IDirect3DDevice9_GetRenderTargetData(d, bb, sys);
	IDirect3DSurface9_Release(bb);
	if (FAILED(h)) return h;
	h = IDirect3DSurface9_LockRect(sys, &lr, NULL, D3DLOCK_READONLY);
	if (FAILED(h)) return h;
	*corner = ((DWORD *)lr.pBits)[2 * lr.Pitch / 4 + 2] & 0xffffff;
	*center = ((DWORD *)((BYTE *)lr.pBits + (H / 2) * lr.Pitch))[W / 2] & 0xffffff;
	IDirect3DSurface9_UnlockRect(sys);
	return S_OK;
}

int main(int argc, char **argv)
{
	int frames = argc > 1 ? atoi(argv[1]) : 60, i;
	WNDCLASSA wc = {0};
	wc.lpfnWndProc = wp;
	wc.hInstance = GetModuleHandleA(NULL);
	wc.lpszClassName = "d3d9clear";
	RegisterClassA(&wc);
	RECT r = {0, 0, W, H};
	AdjustWindowRect(&r, WS_OVERLAPPEDWINDOW, FALSE);
	HWND hw = CreateWindowA("d3d9clear", "d3d9clear", WS_OVERLAPPEDWINDOW | WS_VISIBLE, 0, 0, r.right - r.left,
				r.bottom - r.top, NULL, NULL, wc.hInstance, NULL);
	if (!hw) FAIL("CreateWindow", GetLastError());
	IDirect3D9 *d3 = Direct3DCreate9(D3D_SDK_VERSION);
	if (!d3) FAIL("Direct3DCreate9", 0);
	D3DADAPTER_IDENTIFIER9 id;
	D3DCAPS9 caps;
	HRESULT h = IDirect3D9_GetAdapterIdentifier(d3, D3DADAPTER_DEFAULT, 0, &id);
	if (FAILED(h)) FAIL("GetAdapterIdentifier", h);
	h = IDirect3D9_GetDeviceCaps(d3, D3DADAPTER_DEFAULT, D3DDEVTYPE_HAL, &caps);
	if (FAILED(h)) FAIL("GetDeviceCaps", h);
	printf("d3d9 adapter=\"%s\" vs=%lu.%lu ps=%lu.%lu maxtex=%lu\n", id.Description,
	       (unsigned long)D3DSHADER_VERSION_MAJOR(caps.VertexShaderVersion), (unsigned long)D3DSHADER_VERSION_MINOR(caps.VertexShaderVersion),
	       (unsigned long)D3DSHADER_VERSION_MAJOR(caps.PixelShaderVersion), (unsigned long)D3DSHADER_VERSION_MINOR(caps.PixelShaderVersion),
	       (unsigned long)caps.MaxTextureWidth);
	fflush(stdout);
	D3DPRESENT_PARAMETERS pp = {0};
	pp.Windowed = TRUE;
	pp.SwapEffect = D3DSWAPEFFECT_DISCARD;
	pp.BackBufferFormat = D3DFMT_X8R8G8B8;
	pp.BackBufferWidth = W;
	pp.BackBufferHeight = H;
	pp.hDeviceWindow = hw;
	pp.PresentationInterval = D3DPRESENT_INTERVAL_IMMEDIATE;
	IDirect3DDevice9 *d = NULL;
	h = IDirect3D9_CreateDevice(d3, D3DADAPTER_DEFAULT, D3DDEVTYPE_HAL, hw, D3DCREATE_SOFTWARE_VERTEXPROCESSING, &pp, &d);
	if (FAILED(h)) FAIL("CreateDevice", h);
	IDirect3DSurface9 *sys = NULL;
	h = IDirect3DDevice9_CreateOffscreenPlainSurface(d, W, H, D3DFMT_X8R8G8B8, D3DPOOL_SYSTEMMEM, &sys, NULL);
	if (FAILED(h)) FAIL("CreateOffscreenPlainSurface", h);
	struct vtx tri[3] = {{W / 2.0f, 16, 0.5f, 1, 0xff0000ff}, {W - 16.0f, H - 16.0f, 0.5f, 1, 0xff0000ff}, {16, H - 16.0f, 0.5f, 1, 0xff0000ff}};
	IDirect3DDevice9_SetRenderState(d, D3DRS_LIGHTING, FALSE);
	IDirect3DDevice9_SetRenderState(d, D3DRS_CULLMODE, D3DCULL_NONE);
	h = IDirect3DDevice9_SetFVF(d, D3DFVF_XYZRHW | D3DFVF_DIFFUSE);
	if (FAILED(h)) FAIL("SetFVF", h);
	DWORD corner = 0, center = 0;
	LARGE_INTEGER f, t0, t1;
	QueryPerformanceFrequency(&f);
	for (i = 0; i <= frames; i++) {
		if (i == 1) QueryPerformanceCounter(&t0); /* frame 0 builds shaders and pipelines: not timed */
		h = IDirect3DDevice9_Clear(d, 0, NULL, D3DCLEAR_TARGET, 0xffff8000, 1.0f, 0);
		if (FAILED(h)) FAIL("Clear", h);
		h = IDirect3DDevice9_BeginScene(d);
		if (FAILED(h)) FAIL("BeginScene", h);
		h = IDirect3DDevice9_DrawPrimitiveUP(d, D3DPT_TRIANGLELIST, 1, tri, sizeof tri[0]);
		if (FAILED(h)) FAIL("DrawPrimitiveUP", h);
		h = IDirect3DDevice9_EndScene(d);
		if (FAILED(h)) FAIL("EndScene", h);
		if (i == 0) {
			h = pixels(d, sys, &corner, &center);
			if (FAILED(h)) FAIL("GetRenderTargetData", h);
		}
		h = IDirect3DDevice9_Present(d, NULL, NULL, NULL, NULL);
		if (FAILED(h)) FAIL("Present", h);
	}
	QueryPerformanceCounter(&t1);
	double ms = frames ? (t1.QuadPart - t0.QuadPart) * 1000.0 / f.QuadPart / frames : 0;
	int ok = corner == 0xff8000 && center == 0x0000ff;
	printf("d3d9 %s bits=%d clear=%06lx(want ff8000) tri=%06lx(want 0000ff) frames=%d ms_per_frame=%.2f\n", ok ? "OK" : "FAIL call=pixels",
	       (int)sizeof(void *) * 8, (unsigned long)corner, (unsigned long)center, frames, ms);
	fflush(stdout);
	IDirect3DSurface9_Release(sys);
	IDirect3DDevice9_Release(d);
	IDirect3D9_Release(d3);
	DestroyWindow(hw);
	return ok ? 0 : 1;
}
