//! Streaming AES-256-GCM encryption with a 96-bit IV and no AAD — what Node's
//! `createCipheriv('aes-256-gcm')` + `update()`… + `final()` + `getAuthTag()`
//! produces, which is what the desktop's chunked attachment encryption writes:
//! `ciphertext || tag(16)`, one GCM stream over the whole file.
//!
//! Built from RustCrypto's `aes` (block cipher, for E(K, J0) and H), `ctr`
//! (CTR32-BE keystream from inc32(J0)) and `ghash`. The test below proves it
//! byte-identical to the one-shot `aes-gcm` crate for many split patterns.

use aes::cipher::{BlockEncrypt, KeyInit, KeyIvInit, StreamCipher};
use aes::Aes256;
use ghash::universal_hash::UniversalHash;
use ghash::GHash;

type Ctr = ctr::Ctr32BE<Aes256>;

pub struct GcmStream {
    ctr: Ctr,
    ghash: GHash,
    tag_mask: [u8; 16],
    /// Ciphertext not yet absorbed into GHASH (GHASH works on 16-byte blocks).
    pending: Vec<u8>,
    len: u64,
}

impl GcmStream {
    pub fn new(key: &[u8; 32], iv: &[u8; 12]) -> Self {
        let aes = Aes256::new(key.into());
        let mut h = [0u8; 16];
        aes.encrypt_block((&mut h).into());
        let mut j0 = [0u8; 16];
        j0[..12].copy_from_slice(iv);
        j0[15] = 1;
        let mut tag_mask = j0;
        aes.encrypt_block((&mut tag_mask).into());
        let mut ctr_iv = j0;
        ctr_iv[15] = 2; // inc32(J0)
        GcmStream { ctr: Ctr::new(key.into(), &ctr_iv.into()), ghash: GHash::new(&h.into()), tag_mask, pending: Vec::with_capacity(16), len: 0 }
    }

    /// Encrypts `data` in place.
    pub fn update(&mut self, data: &mut [u8]) {
        self.ctr.apply_keystream(data);
        self.len += data.len() as u64;
        let mut rest: &[u8] = data;
        if !self.pending.is_empty() {
            let take = (16 - self.pending.len()).min(rest.len());
            self.pending.extend_from_slice(&rest[..take]);
            rest = &rest[take..];
            if self.pending.len() == 16 {
                self.ghash.update(&[*ghash::Block::from_slice(&self.pending)]);
                self.pending.clear();
            }
        }
        let full = rest.len() / 16 * 16;
        for block in rest[..full].as_chunks::<16>().0 {
            self.ghash.update(&[*ghash::Block::from_slice(block)]);
        }
        self.pending.extend_from_slice(&rest[full..]);
    }

    /// The 16-byte authentication tag.
    pub fn finalize(mut self) -> [u8; 16] {
        if !self.pending.is_empty() {
            self.ghash.update_padded(&self.pending);
        }
        let mut lens = [0u8; 16]; // len(AAD)=0 || len(C) in bits
        lens[8..].copy_from_slice(&(self.len * 8).to_be_bytes());
        self.ghash.update(&[lens.into()]);
        let s = self.ghash.finalize();
        let mut tag = [0u8; 16];
        for i in 0..16 {
            tag[i] = s[i] ^ self.tag_mask[i];
        }
        tag
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use aes_gcm::aead::Aead;
    use aes_gcm::{Aes256Gcm, Nonce};

    #[test]
    fn matches_one_shot_aes_gcm_for_any_chunking() {
        let key = [7u8; 32];
        let iv = [9u8; 12];
        for total in [0usize, 1, 15, 16, 17, 31, 32, 33, 1000, 65_537] {
            let pt: Vec<u8> = (0..total).map(|i| (i * 31 % 251) as u8).collect();
            let expect = aes_gcm::KeyInit::new_from_slice(&key)
                .map(|c: Aes256Gcm| c.encrypt(Nonce::from_slice(&iv), pt.as_slice()).unwrap())
                .unwrap();
            for split in [1usize, 3, 16, 17, 4096, usize::MAX] {
                let mut s = GcmStream::new(&key, &iv);
                let mut out = Vec::new();
                for chunk in pt.chunks(split.min(total.max(1))) {
                    let mut c = chunk.to_vec();
                    s.update(&mut c);
                    out.extend_from_slice(&c);
                }
                out.extend_from_slice(&s.finalize());
                assert_eq!(out, expect, "total={total} split={split}");
            }
        }
    }
}
