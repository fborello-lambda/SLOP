// Opens the bench serial port. The only module that loads the native serialport binding, and only when
// the app has a bench port, so the tests never load it.
//
// The bench is an ESP32-S3 on its native USB Serial/JTAG. Opening that port resets the board, so the
// backend opens it once and keeps it open. DTR and RTS go low right after the open, as
// .agents/skills/boards/bench_cmd.py does: toggling them later would reset the bench again.
export async function openBenchSerial(path, { baudRate = 115200 } = {}) {
  const { SerialPort } = await import('serialport');
  const port = new SerialPort({ path, baudRate, autoOpen: false, hupcl: false });
  await new Promise((res, rej) => port.open((err) => (err ? rej(err) : res())));
  await new Promise((res) => port.set({ dtr: false, rts: false }, () => res()));
  return port;
}
