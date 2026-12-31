import { createConnection } from "node:net";
import { extname } from "node:path";
import { config } from "../../config.js";

export const uploadLimit = 20 * 1024 * 1024;

// Check both content and declared type. This is a format allowlist, not a
// substitute for scanning untrusted content or sanitizing it on the client.
export function detectType(file: Express.Multer.File) {
  const { buffer, originalname, mimetype } = file;
  const ext = extname(originalname).toLowerCase();
  if (ext === ".pdf" && mimetype === "application/pdf" &&
      /^%PDF-\d\.\d/.test(buffer.toString("latin1", 0, 8)) &&
      /%%EOF\s*$/.test(buffer.subarray(-1024).toString("latin1"))) return mimetype;
  if (ext === ".png" && mimetype === "image/png" &&
      buffer.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) &&
      buffer.subarray(-12).equals(Buffer.from("0000000049454e44ae426082", "hex"))) return mimetype;
  if ([".jpg", ".jpeg"].includes(ext) && mimetype === "image/jpeg" &&
      buffer.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex")) &&
      buffer.subarray(-2).equals(Buffer.from("ffd9", "hex"))) return mimetype;
  return null;
}

// clamd INSTREAM protocol. Only the exact clean response permits ingestion.
// Use an isolated, trusted service network, never a public clamd endpoint.
export async function clean(bytes: Buffer): Promise<boolean> {
  const host = config.clamavHost;
  if (!host) {
    if (config.env === "production") throw new Error("No malware scanner configured");
    return true;
  }
  return scan(bytes, host);
}

export function scan(bytes: Buffer, host: string, port = 3310): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host, port });
    const timer = setTimeout(() => socket.destroy(new Error("Scanner timeout")), 30_000);
    let reply = "";
    socket.on("connect", () => {
      socket.write("zINSTREAM\0");
      for (let start = 0; start < bytes.length; start += 65536) {
        const chunk = bytes.subarray(start, start + 65536);
        const size = Buffer.alloc(4);
        size.writeUInt32BE(chunk.length);
        socket.write(size);
        socket.write(chunk);
      }
      socket.write(Buffer.alloc(4));
    });
    socket.on("data", (data) => {
      reply += data.toString("utf8");
      if (reply.length > 4096) socket.destroy(new Error("Invalid scanner response"));
      else if (reply.includes("\0")) {
        if (reply === "stream: OK\0") resolve(true);
        else if (reply.endsWith(" FOUND\0")) resolve(false);
        else reject(new Error("Scanner failed"));
        socket.destroy();
      }
    });
    socket.on("error", reject);
    socket.on("close", () => {
      clearTimeout(timer);
      reject(new Error("Scanner connection closed"));
    });
  });
}
