/** Chooses the source a reviewer receives. A file that does not fit is left out completely. */
export function sourcePacket(files: Record<string, string>, budget: number): string {
  let packet = '';
  for (const [path, text] of Object.entries(files)) {
    const section = `----- ${path} -----\n${text}\n`;
    if (packet.length + section.length <= budget) packet += section;
  }
  return packet;
}
