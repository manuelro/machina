/** Chooses the source a reviewer receives. A file that does not fit is sent as a labeled excerpt. */
export function sourcePacket(files: Record<string, string>, budget: number): string {
  let packet = '';
  for (const [path, text] of Object.entries(files)) {
    const section = `----- ${path} -----\n${text}\n`;
    if (packet.length + section.length <= budget) {packet += section; continue;}
    const header = `----- ${path} (excerpt; the rest was not reviewed) -----\n`;
    const room = budget - packet.length - header.length - 1;
    if (room > 0) packet += `${header}${text.slice(0, room)}\n`;
  }
  return packet;
}
