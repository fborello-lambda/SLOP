# Flash test page (esptool-js 0.7.1)

Bring-up page to flash and check a board from the browser before the web
app does it. Tested on 2026-12-12:

| Board | USB bridge | Image at 0x0 | Flash time | Boot-slot MD5 |
| --- | --- | --- | --- | --- |
| 7 inch controller (ESP32-S3) | CH343 (1a86:55d3) | 1485792 B merged | 12.2 s at 921600 | MATCH |
| tank (ESP32-C3) | native USB Serial/JTAG (303a:1001) | 911072 B merged | 7.6 s at 921600, twice in a row | MATCH |

No manual boot-mode step was needed on either board.

## Serve it

```sh
idf.py -C firmware/tank build merge-bin -o merged.bin   # or any node
cp firmware/tank/build/merged.bin firmware/tank/build/slop_tank.bin out/flash-test/
cp .agents/skills/boards/flash-page/{index.html,app.js} out/flash-test/
cd out/flash-test && python -m http.server 8000 --bind 127.0.0.1
```

Open http://localhost:8000 in Chrome or Edge. Web Serial needs a secure
context; `localhost` counts. Firefox and Safari have no Web Serial.

esptool-js loads from
`https://cdn.jsdelivr.net/npm/esptool-js@0.7.1/bundle.js`, so the machine
needs internet access.

## What you do

1. Plug the board into its UART USB-C port (CH343 on the 7 inch board).
   Close any `idf.py monitor` or other program that holds the port. Another
   browser tab that picked the port also holds it ("Failed to open serial
   port"): disconnect there first.
   With several Espressif boards plugged in, Chrome lists several "USB
   JTAG/serial debug unit" entries. Match the `ttyACMn` name against
   `ls -l /dev/serial/by-id/`, which shows each board's MAC.
2. Click **Connect** and pick the port in Chrome's dialog. The page resets
   the board into the bootloader, loads the flasher stub and shows chip
   name, description, base MAC and flash size.

## Buttons

- **Connect**: `loader.main()` (detect chip, load stub, switch to the chosen
  baud), then `chip.readMac()` and `detectFlashSize()`.
- **Disconnect**: closes the port.
- **Add image / Remove**: list of `.bin` + offset pairs. Default row is offset
  `0x0` for a merged image (`idf.py merge-bin` or `slop build`). For the
  controller pick `out/controller/slop_controller_merged.bin` at `0x0`. A merged
  image overwrites the whole layout and leaves NVS empty, so the boot count
  restarts. For separate files (SLOP `partitions.csv`) use `0x0` bootloader
  (ESP32-S3; `0x0` also on ESP32-C3), `0x8000` partition table, `0xf000`
  otadata, `0x20000` app (ota_0). "Add image" proposes `0x20000`.
- **Erase all flash first**: full chip erase before writing. Erases NVS too.
- **Flash and hard reset**: `writeFlash` with compression, flash mode, freq
  and size kept from the image header, progress bar and elapsed time. Then
  `after("hard_reset")` and the page disconnects, because the board now runs
  its app. Click Connect again to verify.
- **Read partitions + otadata, MD5 the boot slot**: choose the app `.bin`
  (or type its size and the expected MD5). The page reads the partition
  table at `0x8000`, reads both otadata sectors, picks the boot slot (highest
  valid `ota_seq`, slot `(seq - 1) % number_of_ota_slots`; no valid otadata
  means factory, else `ota_0`), runs `flashMd5sum(slot_offset, size)` on the
  board and compares with the MD5 of the file. Shows MATCH or MISMATCH.
- **Clear**: clears the log.

## What it does not do

- It does not model app rollback. A `PENDING_VERIFY` image counts as valid
  here even if the bootloader would later roll it back.
- It does not check signatures, secure boot or flash encryption. SLOP never
  enables those.
- The boot-slot choice skips `INVALID` and `ABORTED` otadata entries, like
  the bootloader with `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=y`, which every
  SLOP project sets. On a build without rollback the page can name the wrong
  slot.
- It reads the partition table at `0x8000` only and does not check the
  table's MD5 entry.
- `flashMd5sum` covers only `size` bytes from the slot start. A typed size
  smaller than the app gives a MATCH on a prefix. A report check must use
  the exact `firmware_size`.
- Offsets must be sector aligned (multiples of `0x1000`). An empty offset
  field is refused, not read as `0x0`.
- A MATCH proves the slot holds the same bytes as the file. It says nothing
  about which bytes the board ran before the reset.
- Connecting resets the board (DTR/RTS). Expect the app to restart.
