//! Host shim for the only esp_idf_svc items that upstream ssr.rs and sensor.rs use.
//! It records the GPIO5 level and serves a settable MAX31855 word. No other behavior.
pub mod hal {
    use std::sync::atomic::{AtomicBool, AtomicU32};
    pub static PIN_LEVEL: AtomicBool = AtomicBool::new(false);
    pub static PIN_WRITES: AtomicU32 = AtomicU32::new(0);
    pub static SPI_WORD: AtomicU32 = AtomicU32::new(0);
    #[derive(Debug)]
    pub struct EspError;
    impl std::fmt::Display for EspError {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { write!(f, "esp error") }
    }
    impl std::error::Error for EspError {}
    pub mod gpio {
        use super::*;
        use std::marker::PhantomData;
        use std::sync::atomic::Ordering;
        pub struct Output;
        pub struct PinDriver<'a, MODE> { _m: PhantomData<&'a MODE> }
        pub struct Gpio5;
        impl<'a> PinDriver<'a, Output> {
            pub fn output(_p: Gpio5) -> Result<Self, EspError> { Ok(Self { _m: PhantomData }) }
            pub fn set_high(&mut self) -> Result<(), EspError> {
                PIN_LEVEL.store(true, Ordering::SeqCst); PIN_WRITES.fetch_add(1, Ordering::SeqCst); Ok(())
            }
            pub fn set_low(&mut self) -> Result<(), EspError> {
                PIN_LEVEL.store(false, Ordering::SeqCst); PIN_WRITES.fetch_add(1, Ordering::SeqCst); Ok(())
            }
        }
    }
    pub mod spi {
        use super::*;
        use std::marker::PhantomData;
        use std::sync::atomic::Ordering;
        pub struct SpiDriver<'a> { _m: PhantomData<&'a ()> }
        pub struct SpiDeviceDriver<'a, D> { _m: PhantomData<&'a D> }
        impl<'a> SpiDeviceDriver<'a, SpiDriver<'a>> {
            pub fn new_stub() -> Self { Self { _m: PhantomData } }
            pub fn read(&mut self, buf: &mut [u8]) -> Result<(), EspError> {
                buf.copy_from_slice(&SPI_WORD.load(Ordering::SeqCst).to_be_bytes()); Ok(())
            }
        }
    }
}
