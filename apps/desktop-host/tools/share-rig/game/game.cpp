// Share test rig "game" (Windows, D3D11). A deterministic GPU load: frame N is a pure function of N, with N stamped as a
// 32-cell black/white barcode in the top 64 px, so the receiver can name every frame it got and the reference picture
// can be regenerated (`--ref`). The extra GPU work never reaches the picture (it is multiplied by (N>>31) == 0), so
// load tuning does not change the reference.
//
//   game.exe [--w 2560] [--h 1440] [--cap 80] [--gpu 90] [--extra 200] [--secs 0] [--title ShareRigGame] [--log game.csv]
//   game.exe --ref frames.txt out.bgra [--w ..] [--h ..]   (one frame number per line -> raw BGRA frames, no window)
// Build: cl /O2 /EHsc game.cpp d3d11.lib dxgi.lib d3dcompiler.lib user32.lib winmm.lib
#define NOMINMAX
#include <windows.h>
#include <d3d11.h>
#include <dxgi1_5.h>
#include <d3dcompiler.h>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>
#include <algorithm>

static const char* HLSL = R"(
cbuffer C : register(b0) { uint N; uint extra; float2 res; };
void VS(uint id : SV_VertexID, out float4 p : SV_Position) {
  float2 uv = float2((id << 1) & 2, id & 2);
  p = float4(uv * float2(2, -2) + float2(-1, 1), 0, 1);
}
float h1(uint2 p, uint n) {
  uint h = p.x * 73856093u ^ p.y * 19349663u ^ n * 83492791u;
  h ^= h >> 13; h *= 1274126177u; h ^= h >> 16; h *= 2246822519u; h ^= h >> 13;
  return (h & 0xFFFFFFu) / 16777216.0;
}
float vnoise(float2 p, uint n) {
  float2 i = floor(p), f = frac(p); f = f * f * (3 - 2 * f);
  uint2 q = (uint2)(int2(i) & 0xFFFF);
  return lerp(lerp(h1(q, n), h1(q + uint2(1, 0), n), f.x), lerp(h1(q + uint2(0, 1), n), h1(q + uint2(1, 1), n), f.x), f.y);
}
float4 PS(float4 sp : SV_Position) : SV_Target {
  if (sp.y < 64.0) {
    uint cell = (uint)(sp.x / (res.x / 32.0));
    if (cell >= 32) return float4(0, 0, 0, 1);
    return ((N >> (31 - cell)) & 1) ? float4(1, 1, 1, 1) : float4(0, 0, 0, 1);
  }
  // HARD SCENE (owner 2026-12-14: the demo must move far more pixels): the whole frame changes every frame.
  // A fast camera: pans ~23 px/frame diagonally with a slow rotation and zoom breathing, over a 4-octave detail
  // texture (fine in the last octaves, ~2 px features), a second layer moving the other way (parallax), a road-like
  // striped band with hard edges, ~100 fast particles, and grain that is new every frame. A pure function of N.
  float t = (float)N;
  float2 c = sp.xy - res * 0.5;
  float a = 0.0008 * t, ca = cos(a), sa = sin(a);
  float zm = 1.0 + 0.08 * sin(t * 0.021);
  float2 p = float2(ca * c.x - sa * c.y, sa * c.x + ca * c.y) / zm + float2(t * 7.0, t * 3.5);
  float v = 0, amp = 0.5, fr = 1.0 / 220.0;
  [unroll] for (int o = 0; o < 4; o++) { v += amp * vnoise(p * fr + o * 11.7, 7u); fr *= 1.9; amp *= 0.55; }
  float2 p2 = (c * 1.7) / zm + float2(-t * 11.0, t * 2.0);
  float v2 = vnoise(p2 / 14.0, 3u) * 0.6 + vnoise(p2 / 6.0, 5u) * 0.4;
  float3 col = lerp(float3(0.45, 0.45, 0.45), 0.5 + 0.5 * cos(6.2832 * (v * 1.2 + float3(0.0, 0.33, 0.67))), 0.40) * (0.7 + 0.3 * v2);
  float band = step(0.5, frac((sp.x + t * 15.0) / 37.0)) * step(0.55, frac(sp.y / 233.0 + 0.1));
  col = lerp(col, float3(0.9, 0.9, 0.85) * (0.4 + 0.6 * v2), band * 0.55);
  [loop] for (uint i = 0; i < 100; i++) {
    float2 q = float2(h1(uint2(i, 1), 1u), h1(uint2(i, 2), 1u));
    float2 vel = (float2(h1(uint2(i, 3), 1u), h1(uint2(i, 4), 1u)) - 0.5) * 30.0 + float2(12, 0);
    float2 pos = frac(q + vel * t / res) * res;
    float d = length(sp.xy - pos);
    float r = 3.0 + 6.0 * h1(uint2(i, 5), 1u);
    col += smoothstep(r, r * 0.4, d) * (0.4 + 0.6 * float3(h1(uint2(i, 6), 1u), h1(uint2(i, 7), 1u), h1(uint2(i, 8), 1u)));
  }
  col += (h1(uint2(sp.xy), N) - 0.5) * 0.008;
  float acc = 0;
  [loop] for (uint k = 0; k < extra; k++) acc += sin(acc * 0.99 + k * 0.37 + sp.x * 0.001);
  col += (float)(N >> 31) * acc;
  return float4(saturate(col), 1);
}
)";

struct CB { UINT n, extra; float w, h; };
static ID3D11Device* dev; static ID3D11DeviceContext* ctx;
static ID3D11VertexShader* vs; static ID3D11PixelShader* ps; static ID3D11Buffer* cb;

static bool compile() {
  ID3DBlob *b = 0, *e = 0;
  if (FAILED(D3DCompile(HLSL, strlen(HLSL), 0, 0, 0, "VS", "vs_5_0", 0, 0, &b, &e))) { if (e) fprintf(stderr, "%s\n", (char*)e->GetBufferPointer()); return false; }
  dev->CreateVertexShader(b->GetBufferPointer(), b->GetBufferSize(), 0, &vs); b->Release();
  if (FAILED(D3DCompile(HLSL, strlen(HLSL), 0, 0, 0, "PS", "ps_5_0", 0, 0, &b, &e))) { if (e) fprintf(stderr, "%s\n", (char*)e->GetBufferPointer()); return false; }
  dev->CreatePixelShader(b->GetBufferPointer(), b->GetBufferSize(), 0, &ps); b->Release();
  D3D11_BUFFER_DESC d = {sizeof(CB), D3D11_USAGE_DEFAULT, D3D11_BIND_CONSTANT_BUFFER, 0, 0, 0};
  return SUCCEEDED(dev->CreateBuffer(&d, 0, &cb));
}
static void draw(ID3D11RenderTargetView* rtv, UINT w, UINT h, UINT n, UINT extra) {
  CB c = {n, extra, (float)w, (float)h};
  ctx->UpdateSubresource(cb, 0, 0, &c, 0, 0);
  D3D11_VIEWPORT vp = {0, 0, (float)w, (float)h, 0, 1};
  ctx->RSSetViewports(1, &vp);
  ctx->OMSetRenderTargets(1, &rtv, 0);
  ctx->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
  ctx->VSSetShader(vs, 0, 0); ctx->PSSetShader(ps, 0, 0); ctx->PSSetConstantBuffers(0, 1, &cb);
  ctx->Draw(3, 0);
}
static bool mkdev() {
  // The RTX card, not the AMD one: pick the adapter with the most dedicated VRAM.
  IDXGIFactory1* f; CreateDXGIFactory1(__uuidof(IDXGIFactory1), (void**)&f);
  IDXGIAdapter1 *a, *best = 0; SIZE_T bm = 0;
  for (UINT i = 0; f->EnumAdapters1(i, &a) == S_OK; i++) { DXGI_ADAPTER_DESC1 d; a->GetDesc1(&d); if (d.DedicatedVideoMemory > bm) { bm = d.DedicatedVideoMemory; best = a; } }
  D3D_FEATURE_LEVEL fl;
  return SUCCEEDED(D3D11CreateDevice(best, D3D_DRIVER_TYPE_UNKNOWN, 0, 0, 0, 0, D3D11_SDK_VERSION, &dev, &fl, &ctx));
}
static LRESULT CALLBACK wp(HWND h, UINT m, WPARAM w, LPARAM l) { if (m == WM_DESTROY) PostQuitMessage(0); return DefWindowProcW(h, m, w, l); }

int main(int argc, char** argv) {
  SetProcessDPIAware();
  UINT W = 2560, H = 1440, cap = 80, extra = 200, gpu = 90; double secs = 0; std::string title = "ShareRigGame", logp = "game.csv", refl, refo;
  for (int i = 1; i < argc; i++) {
    std::string a = argv[i]; auto nx = [&]() { return i + 1 < argc ? argv[++i] : (char*)"0"; };
    if (a == "--w") W = atoi(nx()); else if (a == "--h") H = atoi(nx()); else if (a == "--cap") cap = atoi(nx());
    else if (a == "--gpu") gpu = atoi(nx()); else if (a == "--extra") extra = atoi(nx()); else if (a == "--secs") secs = atof(nx());
    else if (a == "--title") title = nx(); else if (a == "--log") logp = nx();
    else if (a == "--ref") { refl = nx(); refo = nx(); }
  }
  if (!mkdev() || !compile()) return 2;
  if (!refl.empty()) {
    D3D11_TEXTURE2D_DESC td = {W, H, 1, 1, DXGI_FORMAT_B8G8R8A8_UNORM, {1, 0}, D3D11_USAGE_DEFAULT, D3D11_BIND_RENDER_TARGET, 0, 0};
    ID3D11Texture2D *rt, *st; dev->CreateTexture2D(&td, 0, &rt);
    td.Usage = D3D11_USAGE_STAGING; td.BindFlags = 0; td.CPUAccessFlags = D3D11_CPU_ACCESS_READ; dev->CreateTexture2D(&td, 0, &st);
    ID3D11RenderTargetView* rtv; dev->CreateRenderTargetView(rt, 0, &rtv);
    FILE* in = fopen(refl.c_str(), "r"); FILE* out = fopen(refo.c_str(), "wb"); if (!in || !out) return 3;
    unsigned n; while (fscanf(in, "%u", &n) == 1) {
      draw(rtv, W, H, n, 0); ctx->CopyResource(st, rt);
      D3D11_MAPPED_SUBRESOURCE m; ctx->Map(st, 0, D3D11_MAP_READ, 0, &m);
      for (UINT y = 0; y < H; y++) fwrite((char*)m.pData + (size_t)y * m.RowPitch, 4, W, out);
      ctx->Unmap(st, 0);
    }
    fclose(out); return 0;
  }
  timeBeginPeriod(1);
  WNDCLASSW wc = {}; wc.lpfnWndProc = wp; wc.hInstance = GetModuleHandle(0); wc.lpszClassName = L"ShareRigGame"; wc.hCursor = LoadCursor(0, IDC_ARROW); RegisterClassW(&wc);
  std::wstring wt(title.begin(), title.end());
  HWND hw = CreateWindowExW(0, wc.lpszClassName, wt.c_str(), WS_POPUP | WS_VISIBLE, 0, 0, W, H, 0, 0, wc.hInstance, 0);
  SetForegroundWindow(hw);
  IDXGIDevice* dd; dev->QueryInterface(&dd); IDXGIAdapter* ad; dd->GetParent(__uuidof(IDXGIAdapter), (void**)&ad);
  IDXGIFactory2* f2; ad->GetParent(__uuidof(IDXGIFactory2), (void**)&f2);
  DXGI_SWAP_CHAIN_DESC1 sd = {}; sd.Width = W; sd.Height = H; sd.Format = DXGI_FORMAT_B8G8R8A8_UNORM; sd.SampleDesc.Count = 1;
  sd.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT; sd.BufferCount = 2; sd.SwapEffect = DXGI_SWAP_EFFECT_FLIP_DISCARD; sd.Flags = DXGI_SWAP_CHAIN_FLAG_ALLOW_TEARING;
  IDXGISwapChain1* sc; if (FAILED(f2->CreateSwapChainForHwnd(dev, hw, &sd, 0, 0, &sc))) return 4;
  ID3D11Texture2D* bb; sc->GetBuffer(0, __uuidof(ID3D11Texture2D), (void**)&bb);
  ID3D11RenderTargetView* rtv; dev->CreateRenderTargetView(bb, 0, &rtv);
  // GPU time per frame, from timestamp queries read a few frames late
  struct Q { ID3D11Query *dj, *t0, *t1; bool used; }; Q qs[8] = {};
  for (auto& q : qs) { D3D11_QUERY_DESC d = {D3D11_QUERY_TIMESTAMP_DISJOINT, 0}; dev->CreateQuery(&d, &q.dj); d.Query = D3D11_QUERY_TIMESTAMP; dev->CreateQuery(&d, &q.t0); dev->CreateQuery(&d, &q.t1); }
  FILE* lg = fopen(logp.c_str(), "w"); fprintf(lg, "t,fps,gpu_ms,util_pct,extra\n");
  { FILE* r = fopen("game.ready", "w"); if (r) fclose(r); }
  LARGE_INTEGER fq, t0; QueryPerformanceFrequency(&fq); QueryPerformanceCounter(&t0);
  double next = 0, lastlog = 0, gsum = 0; UINT gn = 0, frames = 0, N = 1, qi = 0, qr = 0; UINT presented = 0;
  auto now = [&]() { LARGE_INTEGER t; QueryPerformanceCounter(&t); return double(t.QuadPart - t0.QuadPart) / fq.QuadPart; };
  MSG msg; bool run = true;
  while (run) {
    while (PeekMessage(&msg, 0, 0, 0, PM_REMOVE)) { if (msg.message == WM_QUIT) run = false; DispatchMessage(&msg); }
    double t = now(); if (secs > 0 && t >= secs) break;
    if (cap) { double iv = 1.0 / cap; if (t < next) { if (next - t > 0.002) Sleep(1); continue; } next = (t - next > iv) ? t + iv : next + iv; }
    Q& q = qs[qi % 8]; ctx->Begin(q.dj); ctx->End(q.t0);
    draw(rtv, W, H, N, extra); ctx->End(q.t1); ctx->End(q.dj); q.used = true; qi++;
    sc->Present(0, DXGI_PRESENT_ALLOW_TEARING); N++; frames++; presented++;
    while (qr + 3 < qi) { // read the oldest finished query
      Q& r = qs[qr % 8]; D3D11_QUERY_DATA_TIMESTAMP_DISJOINT dj; UINT64 a, b;
      if (ctx->GetData(r.dj, &dj, sizeof dj, 0) != S_OK || ctx->GetData(r.t0, &a, 8, 0) != S_OK || ctx->GetData(r.t1, &b, 8, 0) != S_OK) break;
      if (!dj.Disjoint) { gsum += double(b - a) / dj.Frequency * 1000; gn++; } qr++;
    }
    t = now();
    if (t - lastlog >= 1.0) {
      double gms = gn ? gsum / gn : 0, fps = frames / (t - lastlog), util = gms * fps / 10.0;
      fprintf(lg, "%.1f,%.1f,%.2f,%.1f,%u\n", t, fps, gms, util, extra); fflush(lg);
      if (gpu && gn > 5) { double k = std::max(0.7, std::min(1.4, gpu / std::max(util, 5.0))); extra = (UINT)std::max(1.0, std::min(60000.0, extra * k + 1)); }
      lastlog = t; frames = 0; gsum = 0; gn = 0;
    }
  }
  fclose(lg); return 0;
}
