// Only the deployment key uses Windows user credentials. Media keys remain portable via YCB.
use std::{
    fs::File,
    io::{self, Read},
    os::windows::fs::OpenOptionsExt,
    path::Path,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::LocalFree, Security::Cryptography::*,
    Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT,
};
use yo_crypto::Key;
use zeroize::{Zeroize, Zeroizing};

fn transform(input: &[u8], seal: bool) -> io::Result<Zeroizing<Vec<u8>>> {
    let data = CRYPT_INTEGER_BLOB {
        cbData: input.len().try_into().map_err(io::Error::other)?,
        pbData: input.as_ptr().cast_mut(),
    };
    let mut out = CRYPT_INTEGER_BLOB::default();
    // SAFETY: DPAPI borrows data for this call only. No machine scope or interactive prompts.
    let ok = unsafe {
        if seal {
            CryptProtectData(
                &data,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        } else {
            CryptUnprotectData(
                &data,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        }
    };
    if ok == 0 || out.pbData.is_null() {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: DPAPI owns the returned allocation until LocalFree. Erase plaintext first.
    unsafe {
        let bytes = std::slice::from_raw_parts_mut(out.pbData, out.cbData as usize);
        let copy = Zeroizing::new(bytes.to_vec());
        bytes.zeroize();
        LocalFree(out.pbData.cast());
        Ok(copy)
    }
}
pub(super) fn protect(key: &Key) -> io::Result<Zeroizing<Vec<u8>>> {
    transform(key.as_ref(), true)
}
pub(super) fn read(path: &Path) -> Option<Key> {
    let file = File::options()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut data = Vec::new();
    file.take(16385).read_to_end(&mut data).ok()?;
    if data.len() > 16384 {
        return None;
    }
    let key = transform(&data, false).ok()?;
    Some(Zeroizing::new(key.as_slice().try_into().ok()?))
}

#[test]
fn round_trip_and_corruption() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("distribution.sealed");
    let key = yo_crypto::random();
    super::persist(&file, &key).unwrap();
    assert!(super::load(&file).as_ref() == Some(&key));
    let path = file.with_extension("key");
    let mut bytes = std::fs::read(&path).unwrap();
    assert!(!bytes.windows(32).any(|w| w == key.as_ref()));
    bytes[0] ^= 1;
    std::fs::write(&path, &bytes).unwrap();
    assert!(super::load(&file).is_none());
    assert!(super::persist(&file, &key).is_err());
    assert_eq!(std::fs::read(path).unwrap(), bytes);
}
