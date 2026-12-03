//! Enumerate visible font families using the operating system's own font
//! database. No directory scanning, shell commands, extra crates, font file
//! reads through IPC, or network access. The caller runs this off the UI thread.
use std::collections::BTreeMap;

fn normalize(names: Vec<String>) -> Vec<String> {
    let mut families = BTreeMap::new();
    for name in names {
        if name.chars().any(char::is_control) { continue; }
        let name = name.trim();
        if name.is_empty() || name.encode_utf16().count() > 512 {
            continue;
        }
        families.entry(name.to_lowercase()).or_insert_with(|| name.to_owned());
    }
    families.into_values().collect()
}

pub fn list() -> Result<Vec<String>, String> {
    let names = normalize(platform::families()?);
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    if names.is_empty() { return Err("The system font catalog contains no usable families.".into()); }
    Ok(names)
}

#[cfg(target_os = "windows")]
mod platform {
    use std::{ffi::c_void, ptr::null_mut};

    // Minimal DirectWrite ABI, from the Windows SDK dwrite.h. Each interface
    // starts with IUnknown; unused entries are pointer-sized ABI placeholders.
    // The returned interfaces own a reference and are released on every path.
    #[repr(C)]
    struct Guid { data1: u32, data2: u16, data3: u16, data4: [u8; 8] }
    const IID_FACTORY: Guid = Guid {
        data1: 0xb859ee5a, data2: 0xd838, data3: 0x4b5b,
        data4: [0xa2, 0xe8, 0x1a, 0xdc, 0x7d, 0x93, 0xdb, 0x48],
    };
    type HResult = i32;
    type Raw = *mut c_void;
    #[repr(C)]
    struct Unknown {
        query_interface: usize,
        add_ref: usize,
        release: unsafe extern "system" fn(Raw) -> u32,
    }
    #[repr(C)]
    struct Factory {
        base: Unknown,
        get_system_font_collection: unsafe extern "system" fn(Raw, *mut Raw, i32) -> HResult,
    }
    #[repr(C)]
    struct Collection {
        base: Unknown,
        get_font_family_count: unsafe extern "system" fn(Raw) -> u32,
        get_font_family: unsafe extern "system" fn(Raw, u32, *mut Raw) -> HResult,
    }
    #[repr(C)]
    struct Family {
        base: Unknown,
        get_font_collection: usize,
        get_font_count: usize,
        get_font: usize,
        get_family_names: unsafe extern "system" fn(Raw, *mut Raw) -> HResult,
    }
    #[repr(C)]
    struct LocalizedStrings {
        base: Unknown,
        get_count: unsafe extern "system" fn(Raw) -> u32,
        find_locale_name: usize,
        get_locale_name_length: usize,
        get_locale_name: usize,
        get_string_length: unsafe extern "system" fn(Raw, u32, *mut u32) -> HResult,
        get_string: unsafe extern "system" fn(Raw, u32, *mut u16, u32) -> HResult,
    }
    #[link(name = "dwrite")]
    extern "system" {
        fn DWriteCreateFactory(factory_type: u32, iid: *const Guid, factory: *mut Raw) -> HResult;
    }
    struct Com(Raw);
    impl Com {
        fn from_result(hr: HResult, ptr: Raw) -> Result<Self, String> {
            if hr < 0 || ptr.is_null() {
                // Failed COM calls do not transfer a reference to the caller.
                return Err("DirectWrite could not read the font collection.".into());
            }
            Ok(Self(ptr))
        }
        // SAFETY: T must be the vtable of this exact DirectWrite interface.
        unsafe fn table<T>(&self) -> &T { &**(self.0 as *const *const T) }
    }
    impl Drop for Com {
        fn drop(&mut self) {
            // SAFETY: this wrapper owns one valid COM reference.
            unsafe { (self.table::<Unknown>().release)(self.0); }
        }
    }

    pub(super) fn families() -> Result<Vec<String>, String> {
        // SAFETY: all vtable calls use the corresponding SDK signatures,
        // initialized out-pointers, and live COM objects; no pointer escapes.
        unsafe {
            let mut raw = null_mut();
            let hr = DWriteCreateFactory(0, &IID_FACTORY, &mut raw);
            let factory = Com::from_result(hr, raw)?;
            raw = null_mut();
            // TRUE asks DirectWrite to check for fonts installed since the last query.
            let hr = (factory.table::<Factory>().get_system_font_collection)(factory.0, &mut raw, 1);
            let collection = Com::from_result(hr, raw)?;
            let table = collection.table::<Collection>();
            let count = (table.get_font_family_count)(collection.0);
            let mut names = Vec::new();
            for index in 0..count {
                raw = null_mut();
                let hr = (table.get_font_family)(collection.0, index, &mut raw);
                let family = match Com::from_result(hr, raw) {
                    Ok(value) => value, Err(_) => continue,
                };
                raw = null_mut();
                let hr = (family.table::<Family>().get_family_names)(family.0, &mut raw);
                let localized = match Com::from_result(hr, raw) {
                    Ok(value) => value, Err(_) => continue,
                };
                let strings = localized.table::<LocalizedStrings>();
                // Include localized aliases as well as English names so users
                // can find fonts under the names their OS actually displays.
                for i in 0..(strings.get_count)(localized.0) {
                    let mut len = 0u32;
                    if (strings.get_string_length)(localized.0, i, &mut len) < 0 || len == 0 || len > 512 { continue; }
                    let mut buffer = vec![0u16; len as usize + 1];
                    if (strings.get_string)(localized.0, i, buffer.as_mut_ptr(), len + 1) >= 0 {
                        if let Ok(name) = String::from_utf16(&buffer[..len as usize]) { names.push(name); }
                    }
                }
            }
            if names.is_empty() {
                return Err("DirectWrite returned no readable font names.".into());
            }
            Ok(names)
        }
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::ffi::c_void;
    type CfRef = *const c_void;
    #[repr(C)]
    struct CfRange { location: isize, length: isize }
    #[link(name = "CoreText", kind = "framework")]
    extern "C" { fn CTFontManagerCopyAvailableFontFamilyNames() -> CfRef; }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFArrayGetCount(array: CfRef) -> isize;
        fn CFArrayGetValueAtIndex(array: CfRef, index: isize) -> CfRef;
        fn CFStringGetLength(string: CfRef) -> isize;
        fn CFStringGetCharacters(string: CfRef, range: CfRange, buffer: *mut u16);
        fn CFRelease(value: CfRef);
    }
    struct OwnedArray(CfRef);
    impl Drop for OwnedArray {
        fn drop(&mut self) { unsafe { CFRelease(self.0); } }
    }
    pub(super) fn families() -> Result<Vec<String>, String> {
        // SAFETY: CoreText returns a retained array of CFString objects;
        // the array owns each string until it is released.
        unsafe {
            let array = CTFontManagerCopyAvailableFontFamilyNames();
            if array.is_null() { return Err("CoreText could not read installed fonts.".into()); }
            let array = OwnedArray(array);
            let mut names = Vec::new();
            for i in 0..CFArrayGetCount(array.0) {
                let name = CFArrayGetValueAtIndex(array.0, i);
                if name.is_null() { continue; }
                let length = CFStringGetLength(name);
                if !(1..=512).contains(&length) { continue; }
                let mut buffer = vec![0u16; length as usize];
                CFStringGetCharacters(name, CfRange { location: 0, length }, buffer.as_mut_ptr());
                if let Ok(name) = String::from_utf16(&buffer) { names.push(name); }
            }
            Ok(names)
        }
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use std::{ffi::{c_char, c_int, c_void, CStr}, ptr::null_mut};
    type Raw = *mut c_void;
    #[repr(C)]
    struct FontSet { nfont: c_int, sfont: c_int, fonts: *mut Raw }
    #[link(name = "fontconfig")]
    extern "C" {
        fn FcInitLoadConfigAndFonts() -> Raw;
        fn FcConfigDestroy(config: Raw);
        fn FcPatternCreate() -> Raw;
        fn FcPatternDestroy(pattern: Raw);
        fn FcObjectSetCreate() -> Raw;
        fn FcObjectSetAdd(objects: Raw, name: *const c_char) -> c_int;
        fn FcObjectSetDestroy(objects: Raw);
        fn FcFontList(config: Raw, pattern: Raw, objects: Raw) -> *mut FontSet;
        fn FcFontSetDestroy(set: *mut FontSet);
        fn FcPatternGetString(pattern: Raw, object: *const c_char, index: c_int, value: *mut *mut u8) -> c_int;
    }
    struct Owned(Raw, unsafe extern "C" fn(Raw));
    impl Drop for Owned { fn drop(&mut self) { unsafe { (self.1)(self.0); } } }
    impl Owned {
        fn new(raw: Raw, destroy: unsafe extern "C" fn(Raw)) -> Result<Self, String> {
            if raw.is_null() { Err("Fontconfig could not read installed fonts.".into()) }
            else { Ok(Self(raw, destroy)) }
        }
    }
    struct OwnedSet(*mut FontSet);
    impl Drop for OwnedSet { fn drop(&mut self) { unsafe { FcFontSetDestroy(self.0); } } }

    pub(super) fn families() -> Result<Vec<String>, String> {
        // SAFETY: only Fontconfig-owned pointers are passed back into the API.
        // Load a fresh config on refresh; no mutable global config is changed.
        unsafe {
            let config = Owned::new(FcInitLoadConfigAndFonts(), FcConfigDestroy)?;
            let pattern = Owned::new(FcPatternCreate(), FcPatternDestroy)?;
            let objects = Owned::new(FcObjectSetCreate(), FcObjectSetDestroy)?;
            let family = b"family\0".as_ptr().cast::<c_char>();
            if FcObjectSetAdd(objects.0, family) == 0 {
                return Err("Fontconfig could not select font families.".into());
            }
            let set = FcFontList(config.0, pattern.0, objects.0);
            if set.is_null() { return Err("Fontconfig could not enumerate fonts.".into()); }
            let set = OwnedSet(set);
            let mut names = Vec::new();
            let count = (*set.0).nfont;
            if count < 0 || count > (*set.0).sfont || (count > 0 && (*set.0).fonts.is_null()) {
                return Err("Fontconfig returned an invalid font set.".into());
            }
            for i in 0..count {
                let font = *(*set.0).fonts.add(i as usize);
                if font.is_null() { continue; }
                let mut index = 0;
                loop {
                    let mut value = null_mut();
                    // FcResultMatch is zero; each pattern can carry aliases.
                    if FcPatternGetString(font, family, index, &mut value) != 0 || value.is_null() { break; }
                    if let Ok(name) = CStr::from_ptr(value.cast::<c_char>()).to_str() { names.push(name.to_owned()); }
                    index += 1;
                }
            }
            Ok(names)
        }
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
mod platform {
    pub(super) fn families() -> Result<Vec<String>, String> {
        Err("System fonts are unavailable on this platform.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn font_names_are_sorted_deduplicated_and_keep_unicode() {
        let names = ["  Zeta ", "alpha", "ALPHA", "Noto Sans 日本語", "", "a\nb", "O'Font", "A, B"]
            .iter().map(|name| (*name).to_owned()).collect();
        assert_eq!(normalize(names), ["A, B", "alpha", "Noto Sans 日本語", "O'Font", "Zeta"]);
        assert!(normalize(vec!["x".repeat(513)]).is_empty());
    }
    #[test]
    #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
    fn system_font_database_is_readable() {
        let fonts = list().expect("native system font enumeration must succeed");
        // Linux minimal/headless containers may genuinely have no fonts.
        #[cfg(any(target_os = "windows", target_os = "macos"))]
        assert!(!fonts.is_empty(), "a desktop OS must report at least one family");
        assert_eq!(normalize(fonts.clone()), fonts);
    }
}
