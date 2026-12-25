/* Lets the borderless installer window be dragged from anywhere. NSIS cannot handle window messages
 * from a script, so this is the one native piece. installer-hooks.nsh calls Drag(page) once.
 * Build: ./build.sh (writes cldrag.dll, 32-bit like the NSIS stub). CI signs it before bundling. */
#include <windows.h>

static WNDPROC previous;

static LRESULT CALLBACK proc(HWND page, UINT msg, WPARAM wp, LPARAM lp) {
  if (msg == WM_LBUTTONDOWN) {
    ReleaseCapture();
    SendMessageW(GetAncestor(page, GA_ROOT), WM_SYSCOMMAND, SC_MOVE | HTCAPTION, 0);
    return 0;
  }
  return CallWindowProcW(previous, page, msg, wp, lp);
}

__declspec(dllexport) void __stdcall Drag(HWND page) {
  HMODULE self;
  /* Stay loaded: the window keeps calling proc after System::Call returns. */
  if (previous || !IsWindow(page) ||
      !GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_PIN, (LPCWSTR)proc, &self))
    return;
  previous = (WNDPROC)SetWindowLongW(page, GWL_WNDPROC, (LONG)proc);
}

BOOL WINAPI DllMain(HINSTANCE i, DWORD why, LPVOID r) { (void)i; (void)why; (void)r; return TRUE; }
