//! Direct NVENC H.264 encoder for the native screen share (Windows, NVIDIA).
//!
//! Why: the Media Foundation H.264 MFT is Constrained Baseline / CAVLC only and its CBR stops at ~28 of 40 Mbps, which caps
//! the picture quality of a hard in-game scene (share rig 2026-12-14: VMAF ~62). NVENC does High profile, a CBR that really
//! reaches the requested rate, a deep VBV, no B-frames, and reads the D3D11 texture the capture lane wrote with no copy.
//!
//! Licensing / shipping: only the MIT-licensed `nvEncodeAPI.h` from nv-codec-headers (vendored under
//! apps/desktop/native/share-encoder/third_party, bindings in `nvenc_sys.rs`) is used; `nvEncodeAPI64.dll` is part of the
//! NVIDIA driver and is loaded at run time, so nothing proprietary is linked or shipped. No OBS (GPL) code is used.
//!
//! Regenerate `nvenc_sys.rs` (bindgen 0.73, libclang, no rustfmt needed for the check-in but run `rustfmt` on the result):
//! `bindgen nvEncodeAPI.h --no-layout-tests --no-doc-comments --default-enum-style consts --no-prepend-enum-name
//!  --with-derive-default --blocklist-type GUID --allowlist-type '<types used here>' --allowlist-function 'NvEnc.*'
//!  --raw-line 'pub use windows::core::GUID;' -- -x c -I<clang include dir>`, then delete the generated `extern "C"` block
//!  (the two entry points are looked up with GetProcAddress).
//!
//! Stream shape (what the receive side expects, see `apps/desktop/src/utils/h264ReceiverView.ts`): H.264 High, CAVLC (the
//! slice-header normaliser cannot shift CABAC), one slice per picture, no B-frames, infinite GOP (an IDR only on request,
//! SPS/PPS repeated on every IDR), VUI bitstream_restriction present, BT.709 limited-range label.
#![cfg(windows)]

use crate::nvenc_sys::*;
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use windows::core::{Interface, GUID};
use windows::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0};
use windows::Win32::Graphics::Direct3D11::{ID3D11Device, ID3D11Texture2D};
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32};
use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};

/// Which encoder a native share uses: 0 = auto (NVENC on an NVIDIA adapter, Media Foundation elsewhere or when NVENC will
/// not open), 1 = Media Foundation only, 2 = NVENC only (a failure is an error, no fallback; for the rig).
pub static NV_MODE: AtomicU32 = AtomicU32::new(0);
/// NVENC preset P1 (fastest) .. P7 (best quality).
pub static NV_PRESET: AtomicU32 = AtomicU32::new(4);
/// 1 = high quality, 2 = low latency, 3 = ultra low latency (NV_ENC_TUNING_INFO).
pub static NV_TUNING: AtomicU32 = AtomicU32::new(2);
/// 0 = single pass, 1 = two pass (quarter resolution first pass), 2 = two pass full resolution.
pub static NV_MULTIPASS: AtomicU32 = AtomicU32::new(0);
/// VBV buffer length in milliseconds of the target rate. A share may be a few seconds late, so the rate control may spend
/// bits on hard frames; the page's own delay budget bounds how deep this can go.
pub static NV_VBV_MS: AtomicU32 = AtomicU32::new(100);
/// Spatial adaptive quantisation.
pub static NV_AQ: AtomicBool = AtomicBool::new(false);
/// Pictures in flight inside the encoder (1 = wait for every picture before the next).
pub static NV_DEPTH: AtomicU32 = AtomicU32::new(2);
/// Reference frames (1..4).
pub static NV_REFS: AtomicU32 = AtomicU32::new(1);
/// A PLI asks for an intra-refresh wave instead of an IDR (UNVERIFIED against a Chromium receiver: off by default).
pub static NV_INTRA_REFRESH: AtomicBool = AtomicBool::new(false);
/// Test switch: encode the first N pictures and then stop answering, to exercise the in-place restart (0 = off).
pub static NV_FORCE_STALL_AFTER: AtomicU32 = AtomicU32::new(0);

const N_BS: usize = 4;
const NVENC_INFINITE_GOPLENGTH: u32 = 0xffff_ffff;
const API_MAJOR: u32 = 12;
const API_MINOR: u32 = 1;

fn sv(n: u32, hi: bool) -> u32 {
    API_MAJOR | (API_MINOR << 24) | (n << 16) | (7 << 28) | if hi { 1 << 31 } else { 0 }
}

const H264: GUID = GUID::from_values(0x6bc82762, 0x4e63, 0x4ca4, [0xaa, 0x85, 0x1e, 0x50, 0xf3, 0x21, 0xf6, 0xbf]);
const PROFILE_HIGH: GUID = GUID::from_values(0xe7cbc309, 0x4f7a, 0x4b89, [0xaf, 0x2a, 0xd5, 0x37, 0xc9, 0x2b, 0xe3, 0x10]);
const PRESETS: [GUID; 7] = [
    GUID::from_values(0xfc0a8d3e, 0x45f8, 0x4cf8, [0x80, 0xc7, 0x29, 0x88, 0x71, 0x59, 0xe, 0xbf]),
    GUID::from_values(0xf581cfb8, 0x88d6, 0x4381, [0x93, 0xf0, 0xdf, 0x13, 0xf9, 0xc2, 0x7d, 0xab]),
    GUID::from_values(0x36850110, 0x3a07, 0x441f, [0x94, 0xd5, 0x36, 0x70, 0x63, 0x1f, 0x91, 0xf6]),
    GUID::from_values(0x90a7b826, 0xdf06, 0x4862, [0xb9, 0xd2, 0xcd, 0x6d, 0x73, 0xa0, 0x86, 0x81]),
    GUID::from_values(0x21c6e6b4, 0x297a, 0x4cba, [0x99, 0x8f, 0xb6, 0xcb, 0xde, 0x72, 0xad, 0xe3]),
    GUID::from_values(0x8e75c279, 0x6299, 0x4ab6, [0x83, 0x2, 0xb, 0x21, 0x5a, 0x33, 0x5c, 0xf5]),
    GUID::from_values(0x84848c12, 0x6f71, 0x4c13, [0x93, 0x1b, 0x53, 0xe2, 0x83, 0xf5, 0x79, 0x74]),
];

/// One finished picture.
pub struct Done {
    pub au: Vec<u8>,
    pub idr: bool,
}

struct Pending {
    bs: usize,
}

pub struct NvEnc {
    f: NV_ENCODE_API_FUNCTION_LIST,
    enc: *mut c_void,
    init: Box<NV_ENC_INITIALIZE_PARAMS>,
    cfg: Box<NV_ENC_CONFIG>,
    regs: Vec<NV_ENC_REGISTERED_PTR>,
    bs: Vec<NV_ENC_OUTPUT_PTR>,
    ev: Vec<HANDLE>,
    /// The mapped input resource of the picture in bitstream buffer `i` (unmapped once its output is read).
    mapped: Vec<NV_ENC_INPUT_PTR>,
    ring: usize,
    fps: u32,
    bps: u32,
    frame_no: u64,
    pub name: String,
    pub api: (u32, u32),
    inflight: std::collections::VecDeque<Pending>,
    intra_refresh_on: bool,
    pending_refresh: bool,
    stall_after: u32,
}

// The encoder is created, used and dropped on the encode thread only.
unsafe impl Send for NvEnc {}

fn status(what: &str, s: NVENCSTATUS) -> Result<(), String> {
    if s == NV_ENC_SUCCESS {
        Ok(())
    } else {
        Err(format!("{what} failed (NVENCSTATUS {s})"))
    }
}

type GetMax = unsafe extern "C" fn(*mut u32) -> NVENCSTATUS;
type CreateInstance = unsafe extern "C" fn(*mut NV_ENCODE_API_FUNCTION_LIST) -> NVENCSTATUS;

impl NvEnc {
    /// Opens an NVENC session on `dev` and registers `tex` (NV12, the capture lane's pool) as input.
    pub fn open(dev: &ID3D11Device, tex: &[ID3D11Texture2D], w: u32, h: u32, fps: u32, bps: u32) -> Result<NvEnc, String> {
        unsafe {
            let lib = LoadLibraryExW(windows::core::w!("nvEncodeAPI64.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32).map_err(|_| "no_nvenc_driver".to_string())?;
            let get_max = GetProcAddress(lib, windows::core::s!("NvEncodeAPIGetMaxSupportedVersion")).ok_or("no_nvenc_entry")?;
            let create = GetProcAddress(lib, windows::core::s!("NvEncodeAPICreateInstance")).ok_or("no_nvenc_entry")?;
            let get_max: GetMax = std::mem::transmute(get_max);
            let create: CreateInstance = std::mem::transmute(create);
            let mut maxv = 0u32;
            status("NvEncodeAPIGetMaxSupportedVersion", get_max(&mut maxv))?;
            let api = ((maxv >> 4).min(API_MAJOR), if (maxv >> 4) >= API_MAJOR { API_MINOR.min(if (maxv >> 4) == API_MAJOR { maxv & 15 } else { API_MINOR }) } else { maxv & 15 });
            if api.0 < API_MAJOR {
                return Err(format!("nvenc_driver_too_old:{}.{}", maxv >> 4, maxv & 15));
            }

            let mut f = NV_ENCODE_API_FUNCTION_LIST { version: sv(2, false), ..Default::default() };
            status("NvEncodeAPICreateInstance", create(&mut f))?;
            let open_ex = f.nvEncOpenEncodeSessionEx.ok_or("nvenc_no_open")?;
            let mut op = NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS {
                version: sv(1, false),
                deviceType: NV_ENC_DEVICE_TYPE_DIRECTX,
                device: dev.as_raw(),
                apiVersion: API_MAJOR | (API_MINOR << 24),
                ..Default::default()
            };
            let mut enc: *mut c_void = std::ptr::null_mut();
            crate::share_encode::note_open_step("nvenc_session");
            status("nvEncOpenEncodeSessionEx", open_ex(&mut op, &mut enc))?;
            crate::share_encode::note_open_step("nvenc_configure");
            let mut me = NvEnc {
                f,
                enc,
                init: Box::new(Default::default()),
                cfg: Box::new(Default::default()),
                regs: Vec::new(),
                bs: Vec::new(),
                ev: Vec::new(),
                mapped: vec![std::ptr::null_mut(); N_BS],
                ring: 0,
                fps: fps.max(1),
                bps,
                frame_no: 0,
                name: String::new(),
                api,
                inflight: Default::default(),
                intra_refresh_on: false,
                pending_refresh: false,
                stall_after: NV_FORCE_STALL_AFTER.swap(0, Ordering::SeqCst),
            };
            // Any error from here drops `me`, which tears the session down.
            me.configure(tex, w, h)?;
            Ok(me)
        }
    }

    /// Does a direct NVENC session open on `dev` at all (driver present and new enough, a free encode session)? Opens one and closes it
    /// at once: the page's "hardware share by default" decision for an NVIDIA GPU rests on this, not on the vendor id.
    pub fn session_opens(dev: &ID3D11Device) -> Result<(), String> {
        unsafe {
            let lib = LoadLibraryExW(windows::core::w!("nvEncodeAPI64.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32).map_err(|_| "no_nvenc_driver".to_string())?;
            let get_max = GetProcAddress(lib, windows::core::s!("NvEncodeAPIGetMaxSupportedVersion")).ok_or("no_nvenc_entry")?;
            let create = GetProcAddress(lib, windows::core::s!("NvEncodeAPICreateInstance")).ok_or("no_nvenc_entry")?;
            let get_max: GetMax = std::mem::transmute(get_max);
            let create: CreateInstance = std::mem::transmute(create);
            let mut maxv = 0u32;
            status("NvEncodeAPIGetMaxSupportedVersion", get_max(&mut maxv))?;
            if (maxv >> 4) < API_MAJOR {
                return Err(format!("nvenc_driver_too_old:{}.{}", maxv >> 4, maxv & 15));
            }
            let mut f = NV_ENCODE_API_FUNCTION_LIST { version: sv(2, false), ..Default::default() };
            status("NvEncodeAPICreateInstance", create(&mut f))?;
            let open_ex = f.nvEncOpenEncodeSessionEx.ok_or("nvenc_no_open")?;
            let mut op = NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS {
                version: sv(1, false),
                deviceType: NV_ENC_DEVICE_TYPE_DIRECTX,
                device: dev.as_raw(),
                apiVersion: API_MAJOR | (API_MINOR << 24),
                ..Default::default()
            };
            let mut enc: *mut c_void = std::ptr::null_mut();
            status("nvEncOpenEncodeSessionEx", open_ex(&mut op, &mut enc))?;
            if let Some(d) = f.nvEncDestroyEncoder {
                d(enc);
            }
            Ok(())
        }
    }

    fn cap(&self, cap: NV_ENC_CAPS) -> i32 {
        unsafe {
            let Some(get) = self.f.nvEncGetEncodeCaps else { return -1 };
            let mut p = NV_ENC_CAPS_PARAM { version: sv(1, false), capsToQuery: cap, ..Default::default() };
            let mut v = 0i32;
            if get(self.enc, H264, &mut p, &mut v) != NV_ENC_SUCCESS {
                return -1;
            }
            v
        }
    }

    unsafe fn configure(&mut self, tex: &[ID3D11Texture2D], w: u32, h: u32) -> Result<(), String> {
        let (cw, ch) = (self.cap(NV_ENC_CAPS_WIDTH_MAX), self.cap(NV_ENC_CAPS_HEIGHT_MAX));
        if (cw > 0 && w as i32 > cw) || (ch > 0 && h as i32 > ch) {
            return Err(format!("nvenc_size_limit:{w}x{h} over {cw}x{ch}"));
        }
        let ir_cap = self.cap(NV_ENC_CAPS_SUPPORT_INTRA_REFRESH) > 0;
        let preset = PRESETS[(NV_PRESET.load(Ordering::SeqCst).clamp(1, 7) - 1) as usize];
        let tuning = match NV_TUNING.load(Ordering::SeqCst) {
            1 => NV_ENC_TUNING_INFO_HIGH_QUALITY,
            3 => NV_ENC_TUNING_INFO_ULTRA_LOW_LATENCY,
            _ => NV_ENC_TUNING_INFO_LOW_LATENCY,
        };
        let get_preset = self.f.nvEncGetEncodePresetConfigEx.ok_or("nvenc_no_preset")?;
        let mut pc = NV_ENC_PRESET_CONFIG { version: sv(4, true), ..Default::default() };
        pc.presetCfg.version = sv(8, true);
        status("nvEncGetEncodePresetConfigEx", get_preset(self.enc, H264, preset, tuning, &mut pc))?;
        *self.cfg = pc.presetCfg;
        let c = &mut *self.cfg;
        c.version = sv(8, true);
        c.profileGUID = PROFILE_HIGH;
        c.gopLength = NVENC_INFINITE_GOPLENGTH;
        c.frameIntervalP = 1; // no B-frames
        let rc = &mut c.rcParams;
        rc.rateControlMode = NV_ENC_PARAMS_RC_CBR;
        rc.averageBitRate = self.bps;
        rc.maxBitRate = self.bps;
        let vbv = ((self.bps as u64) * NV_VBV_MS.load(Ordering::SeqCst).clamp(20, 4000) as u64 / 1000).min(u32::MAX as u64) as u32;
        rc.vbvBufferSize = vbv;
        rc.vbvInitialDelay = vbv;
        rc.multiPass = match NV_MULTIPASS.load(Ordering::SeqCst) {
            1 => NV_ENC_TWO_PASS_QUARTER_RESOLUTION,
            2 => NV_ENC_TWO_PASS_FULL_RESOLUTION,
            _ => NV_ENC_MULTI_PASS_DISABLED,
        };
        rc.set_enableAQ(NV_AQ.load(Ordering::SeqCst) as u32);
        rc.set_zeroReorderDelay(1);
        rc.set_enableLookahead(0);
        rc.lowDelayKeyFrameScale = 1;
        let hc = &mut c.encodeCodecConfig.h264Config;
        hc.idrPeriod = NVENC_INFINITE_GOPLENGTH;
        hc.set_repeatSPSPPS(1);
        hc.set_outputAUD(0);
        hc.sliceMode = 3; // N slices per picture ...
        hc.sliceModeData = 1; // ... N = 1
        hc.maxNumRefFrames = NV_REFS.load(Ordering::SeqCst).clamp(1, 4);
        hc.chromaFormatIDC = 1;
        hc.entropyCodingMode = NV_ENC_H264_ENTROPY_CODING_MODE_CAVLC;
        hc.adaptiveTransformMode = NV_ENC_H264_ADAPTIVE_TRANSFORM_ENABLE;
        let vui = &mut hc.h264VUIParameters;
        vui.bitstreamRestrictionFlag = 1;
        // The pool is BT.709 limited range (the video processor's output colour space, share.rs `Scaler`): say so.
        vui.videoSignalTypePresentFlag = 1;
        vui.videoFormat = NV_ENC_VUI_VIDEO_FORMAT_UNSPECIFIED;
        vui.videoFullRangeFlag = 0;
        vui.colourDescriptionPresentFlag = 1;
        vui.colourPrimaries = NV_ENC_VUI_COLOR_PRIMARIES_BT709;
        vui.transferCharacteristics = NV_ENC_VUI_TRANSFER_CHARACTERISTIC_BT709;
        vui.colourMatrix = NV_ENC_VUI_MATRIX_COEFFS_BT709;
        if NV_INTRA_REFRESH.load(Ordering::SeqCst) && ir_cap {
            self.intra_refresh_on = true;
            hc.set_enableIntraRefresh(1);
            hc.intraRefreshPeriod = 0x7fff_ffff;
            hc.intraRefreshCnt = (self.fps / 4).max(8);
            hc.set_outputRecoveryPointSEI(1);
        }

        let i = &mut *self.init;
        i.version = sv(6, true);
        i.encodeGUID = H264;
        i.presetGUID = preset;
        i.tuningInfo = tuning;
        i.encodeWidth = w;
        i.maxEncodeWidth = w;
        i.encodeHeight = h;
        i.maxEncodeHeight = h;
        i.darWidth = w;
        i.darHeight = h;
        i.frameRateNum = self.fps;
        i.frameRateDen = 1;
        i.enableEncodeAsync = 1;
        i.enablePTD = 1;
        i.bufferFormat = NV_ENC_BUFFER_FORMAT_NV12;
        i.encodeConfig = &mut *self.cfg;
        let init_enc = self.f.nvEncInitializeEncoder.ok_or("nvenc_no_init")?;
        status("nvEncInitializeEncoder", init_enc(self.enc, &mut *self.init))?;

        let reg = self.f.nvEncRegisterResource.ok_or("nvenc_no_register")?;
        for t in tex {
            let mut r = NV_ENC_REGISTER_RESOURCE {
                version: sv(4, false),
                resourceType: NV_ENC_INPUT_RESOURCE_TYPE_DIRECTX,
                width: w,
                height: h,
                pitch: 0,
                resourceToRegister: t.as_raw(),
                bufferFormat: NV_ENC_BUFFER_FORMAT_NV12,
                bufferUsage: NV_ENC_INPUT_IMAGE,
                ..Default::default()
            };
            status("nvEncRegisterResource", reg(self.enc, &mut r))?;
            self.regs.push(r.registeredResource);
        }
        let mk_bs = self.f.nvEncCreateBitstreamBuffer.ok_or("nvenc_no_bs")?;
        let reg_ev = self.f.nvEncRegisterAsyncEvent.ok_or("nvenc_no_event")?;
        for _ in 0..N_BS {
            let mut b = NV_ENC_CREATE_BITSTREAM_BUFFER { version: sv(1, false), ..Default::default() };
            status("nvEncCreateBitstreamBuffer", mk_bs(self.enc, &mut b))?;
            self.bs.push(b.bitstreamBuffer);
            let e = CreateEventW(None, false, false, None).map_err(|e| format!("CreateEvent: {e}"))?;
            self.ev.push(e);
            let mut ep = NV_ENC_EVENT_PARAMS { version: sv(1, false), completionEvent: e.0, ..Default::default() };
            status("nvEncRegisterAsyncEvent", reg_ev(self.enc, &mut ep))?;
        }
        self.name = format!("NVENC H.264 High (API {}.{}, P{})", self.api.0, self.api.1, NV_PRESET.load(Ordering::SeqCst));
        Ok(())
    }

    /// Pictures that can be queued before the oldest must be read.
    pub fn depth(&self) -> usize {
        (NV_DEPTH.load(Ordering::SeqCst) as usize).clamp(1, N_BS - 1)
    }

    pub fn in_flight(&self) -> usize {
        self.inflight.len()
    }

    /// A PLI-style refresh request: an intra-refresh wave when that is on, otherwise the caller asks for an IDR.
    pub fn wants_refresh_instead_of_idr(&self) -> bool {
        self.intra_refresh_on
    }
    pub fn request_refresh(&mut self) {
        self.pending_refresh = true;
    }

    /// Queues registered picture `slot` for encoding (the GPU copy that wrote it is already flushed on the device).
    pub fn encode(&mut self, slot: usize, idr: bool, ts_us: u64) -> Result<(), String> {
        unsafe {
            if self.stall_after > 0 {
                if self.frame_no >= self.stall_after as u64 {
                    // Test: accept the picture but never answer it.
                    self.inflight.push_back(Pending { bs: usize::MAX });
                    self.frame_no += 1;
                    return Ok(());
                }
            }
            let bsi = self.ring;
            self.ring = (self.ring + 1) % N_BS;
            let map = self.f.nvEncMapInputResource.ok_or("nvenc_no_map")?;
            let mut m = NV_ENC_MAP_INPUT_RESOURCE { version: sv(4, false), registeredResource: self.regs[slot], ..Default::default() };
            status("nvEncMapInputResource", map(self.enc, &mut m))?;
            self.mapped[bsi] = m.mappedResource;
            let mut p = NV_ENC_PIC_PARAMS {
                version: sv(6, true),
                inputWidth: self.init.encodeWidth,
                inputHeight: self.init.encodeHeight,
                inputPitch: self.init.encodeWidth,
                inputBuffer: m.mappedResource,
                outputBitstream: self.bs[bsi],
                completionEvent: self.ev[bsi].0,
                bufferFmt: m.mappedBufferFmt,
                pictureStruct: NV_ENC_PIC_STRUCT_FRAME,
                inputTimeStamp: ts_us,
                ..Default::default()
            };
            self.frame_no += 1;
            if idr {
                p.encodePicFlags = NV_ENC_PIC_FLAG_FORCEIDR | NV_ENC_PIC_FLAG_OUTPUT_SPSPPS;
            } else if self.pending_refresh && self.intra_refresh_on {
                self.pending_refresh = false;
                p.encodePicFlags = NV_ENC_PIC_FLAG_OUTPUT_SPSPPS;
                p.codecPicParams.h264PicParams.forceIntraRefreshWithFrameCnt = (self.fps / 4).max(8);
            }
            let enc = self.f.nvEncEncodePicture.ok_or("nvenc_no_encode")?;
            let r = enc(self.enc, &mut p);
            if r != NV_ENC_SUCCESS && r != NV_ENC_ERR_NEED_MORE_INPUT {
                if let Some(un) = self.f.nvEncUnmapInputResource {
                    un(self.enc, self.mapped[bsi]);
                }
                self.mapped[bsi] = std::ptr::null_mut();
                return Err(format!("nvEncEncodePicture failed (NVENCSTATUS {r}){}", self.last_error()));
            }
            self.inflight.push_back(Pending { bs: bsi });
            Ok(())
        }
    }

    fn last_error(&self) -> String {
        unsafe {
            match self.f.nvEncGetLastErrorString {
                Some(g) => {
                    let p = g(self.enc);
                    if p.is_null() {
                        String::new()
                    } else {
                        format!(": {}", std::ffi::CStr::from_ptr(p).to_string_lossy())
                    }
                }
                None => String::new(),
            }
        }
    }

    /// The oldest queued picture's output: Ok(None) = not done within `wait_ms`.
    pub fn next_output(&mut self, wait_ms: u32) -> Result<Option<Done>, String> {
        unsafe {
            let Some(front) = self.inflight.front() else { return Ok(None) };
            if front.bs == usize::MAX {
                std::thread::sleep(std::time::Duration::from_millis(wait_ms as u64));
                return Ok(None);
            }
            let bsi = front.bs;
            if WaitForSingleObject(self.ev[bsi], wait_ms) != WAIT_OBJECT_0 {
                return Ok(None);
            }
            self.inflight.pop_front();
            let lock = self.f.nvEncLockBitstream.ok_or("nvenc_no_lock")?;
            let unlock = self.f.nvEncUnlockBitstream.ok_or("nvenc_no_unlock")?;
            let mut lb = NV_ENC_LOCK_BITSTREAM { version: sv(1, true), outputBitstream: self.bs[bsi], ..Default::default() };
            let r = lock(self.enc, &mut lb);
            let out = if r == NV_ENC_SUCCESS {
                let au = std::slice::from_raw_parts(lb.bitstreamBufferPtr as *const u8, lb.bitstreamSizeInBytes as usize).to_vec();
                let idr = lb.pictureType == NV_ENC_PIC_TYPE_IDR;
                unlock(self.enc, self.bs[bsi]);
                Ok(Some(Done { au, idr }))
            } else {
                Err(format!("nvEncLockBitstream failed (NVENCSTATUS {r}){}", self.last_error()))
            };
            if let Some(un) = self.f.nvEncUnmapInputResource {
                un(self.enc, self.mapped[bsi]);
            }
            self.mapped[bsi] = std::ptr::null_mut();
            out
        }
    }

    fn vbv_for(bps: u32) -> u32 {
        ((bps as u64) * NV_VBV_MS.load(Ordering::SeqCst).clamp(20, 4000) as u64 / 1000).min(u32::MAX as u64) as u32
    }

    unsafe fn reconfigure(&mut self) -> Result<(), String> {
        let re = self.f.nvEncReconfigureEncoder.ok_or("nvenc_no_reconfigure")?;
        let mut rp = NV_ENC_RECONFIGURE_PARAMS { version: sv(1, true), ..Default::default() };
        rp.reInitEncodeParams = std::ptr::read(&*self.init); // plain-old-data: a bitwise copy
        rp.reInitEncodeParams.encodeConfig = &mut *self.cfg;
        status("nvEncReconfigureEncoder", re(self.enc, &mut rp))
    }

    /// New target rate without a restart or an IDR (the page's bandwidth controller).
    pub fn set_bitrate(&mut self, bps: u32) -> Result<(), String> {
        if bps == self.bps {
            return Ok(());
        }
        unsafe {
            let rc = &mut self.cfg.rcParams;
            rc.averageBitRate = bps;
            rc.maxBitRate = bps;
            let vbv = Self::vbv_for(bps);
            rc.vbvBufferSize = vbv;
            rc.vbvInitialDelay = vbv;
            self.reconfigure()?;
            self.bps = bps;
        }
        Ok(())
    }

    /// The rate control spends `bitrate / frame rate` bits per picture, so a source that delivers fewer pictures than the
    /// nominal rate (a game whose capture drops frames, a 60 Hz window shared at 90) would otherwise leave the rest of the
    /// bitrate unused: the Media Foundation "28 of 40 Mbps cap" in the share rig was exactly this. The lane tells the
    /// encoder the rate it really delivers.
    pub fn set_fps(&mut self, fps: u32) -> Result<(), String> {
        let fps = fps.clamp(1, 240);
        if fps == self.fps {
            return Ok(());
        }
        unsafe {
            self.init.frameRateNum = fps;
            self.reconfigure()?;
        }
        self.fps = fps;
        Ok(())
    }

    pub fn fps(&self) -> u32 {
        self.fps
    }
}

impl Drop for NvEnc {
    fn drop(&mut self) {
        unsafe {
            if self.enc.is_null() {
                return;
            }
            if let Some(un) = self.f.nvEncUnmapInputResource {
                for m in self.mapped.iter_mut().filter(|m| !m.is_null()) {
                    un(self.enc, *m);
                    *m = std::ptr::null_mut();
                }
            }
            if let Some(un) = self.f.nvEncUnregisterAsyncEvent {
                for e in &self.ev {
                    let mut ep = NV_ENC_EVENT_PARAMS { version: sv(1, false), completionEvent: e.0, ..Default::default() };
                    un(self.enc, &mut ep);
                }
            }
            if let Some(d) = self.f.nvEncDestroyBitstreamBuffer {
                for b in &self.bs {
                    d(self.enc, *b);
                }
            }
            if let Some(u) = self.f.nvEncUnregisterResource {
                for r in &self.regs {
                    u(self.enc, *r);
                }
            }
            if let Some(d) = self.f.nvEncDestroyEncoder {
                d(self.enc);
            }
            for e in &self.ev {
                let _ = CloseHandle(*e);
            }
            self.enc = std::ptr::null_mut();
        }
    }
}

/// Whether an adapter with this vendor id can be asked for NVENC at all.
pub fn is_nvidia(vendor_id: u32) -> bool {
    vendor_id == 0x10DE
}
