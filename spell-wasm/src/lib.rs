//! The spelling checker of the script (#303) as a WebAssembly module without JS glue: the worker
//! (src/spell/core.ts) copies UTF-8 text into memory it got from `alloc`, calls `init` once with the
//! Hunspell affix and dictionary files, then `check` / `suggest` per word. Results of `suggest` are
//! words separated by '\n', read from `out_ptr()` (valid until the next call). Nothing here touches
//! anything outside its own memory: no imports at all.
use spellbook::Dictionary;
use std::cell::RefCell;

thread_local! {
    static DICT: RefCell<Option<Dictionary>> = const { RefCell::new(None) };
    static OUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

/// Memory for `n` bytes the caller writes into (given back by `dealloc`).
#[no_mangle]
pub extern "C" fn alloc(n: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(n.max(1));
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `p` / `n` exactly as returned by / given to `alloc`.
#[no_mangle]
pub unsafe extern "C" fn dealloc(p: *mut u8, n: usize) {
    drop(Vec::from_raw_parts(p, 0, n.max(1)));
}

/// UTF-8 text at `p` (invalid text = empty: never a panic).
unsafe fn text<'a>(p: *const u8, n: usize) -> &'a str {
    if n == 0 {
        return "";
    }
    std::str::from_utf8(std::slice::from_raw_parts(p, n)).unwrap_or("")
}

/// Loads the dictionary: 1 = ready, 0 = the files could not be read (the previous one is dropped).
///
/// # Safety
/// Both spans are memory from `alloc` holding the files' bytes.
#[no_mangle]
pub unsafe extern "C" fn init(aff: *const u8, aff_len: usize, dic: *const u8, dic_len: usize) -> i32 {
    let dict = Dictionary::new(text(aff, aff_len), text(dic, dic_len)).ok();
    let ok = dict.is_some() as i32;
    DICT.with(|d| *d.borrow_mut() = dict);
    ok
}

/// 1 = a correct word, 0 = misspelled, -1 = no dictionary loaded.
///
/// # Safety
/// The span is memory from `alloc` holding the word.
#[no_mangle]
pub unsafe extern "C" fn check(p: *const u8, n: usize) -> i32 {
    let word = text(p, n);
    DICT.with(|d| d.borrow().as_ref().map_or(-1, |d| d.check(word) as i32))
}

/// Suggestions for a word: the byte length of the result at `out_ptr()` (0 = none).
///
/// # Safety
/// The span is memory from `alloc` holding the word.
#[no_mangle]
pub unsafe extern "C" fn suggest(p: *const u8, n: usize) -> usize {
    let word = text(p, n);
    let mut out = Vec::new();
    DICT.with(|d| {
        if let Some(d) = d.borrow().as_ref() {
            d.suggest(word, &mut out);
        }
    });
    OUT.with(|o| {
        let mut o = o.borrow_mut();
        *o = out.join("\n").into_bytes();
        o.len()
    })
}

/// Where the last `suggest` result is.
#[no_mangle]
pub extern "C" fn out_ptr() -> *const u8 {
    OUT.with(|o| o.borrow().as_ptr())
}
