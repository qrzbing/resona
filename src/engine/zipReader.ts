export interface ZipEntryInfo {
  name: string;
  compressionMethod: number; // 0 = Store, 8 = Deflate
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

const SIG_LOCAL_FILE = 0x04034b50;
const SIG_CENTRAL_DIR = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const EOCD_MIN_SIZE = 22;
const EOCD_MAX_SCAN = 65557; // 22 + 65535 max comment length
const DEFAULT_MAX_UNCOMPRESSED_BYTES = 20 * 1024 * 1024;
const DEFLATE_CHUNK_BYTES = 64 * 1024;

const utf8Decoder = new TextDecoder('utf-8');

export function isZipBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  return (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) ||
      (bytes[2] === 0x05 && bytes[3] === 0x06))
  );
}

export function listZipEntries(bytes: Uint8Array): ZipEntryInfo[] {
  const len = bytes.byteLength;
  if (len < EOCD_MIN_SIZE) {
    throw new Error('无效的 ZIP 文件：文件长度不足');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, len);
  const minPos = Math.max(0, len - EOCD_MAX_SCAN);
  let eocdPos = -1;

  for (let pos = len - EOCD_MIN_SIZE; pos >= minPos; pos--) {
    if (view.getUint32(pos, true) !== SIG_EOCD) continue;
    const commentLen = view.getUint16(pos + 20, true);
    if (pos + EOCD_MIN_SIZE + commentLen === len) {
      eocdPos = pos;
      break;
    }
  }

  if (eocdPos === -1) {
    throw new Error('无效的 ZIP 文件：未找到中央目录结束记录 (EOCD)');
  }

  const entryCount = view.getUint16(eocdPos + 10, true);
  const cdSize = view.getUint32(eocdPos + 12, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);

  if (
    entryCount === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff
  ) {
    throw new Error('暂不支持 ZIP64 格式压缩包');
  }

  const cdEnd = cdOffset + cdSize;
  if (cdEnd > len || cdOffset > cdEnd) {
    throw new Error('无效的 ZIP 文件：中央目录偏移越界');
  }

  const entries: ZipEntryInfo[] = [];
  let cursor = cdOffset;

  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > cdEnd) {
      throw new Error('无效的 ZIP 文件：中央目录条目截断');
    }
    if (view.getUint32(cursor, true) !== SIG_CENTRAL_DIR) {
      throw new Error('无效的 ZIP 文件：中央目录签名无效');
    }

    const compressionMethod = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      throw new Error('暂不支持 ZIP64 格式压缩包');
    }

    const nextCursor = cursor + 46 + nameLen + extraLen + commentLen;
    if (nextCursor > len) {
      throw new Error('无效的 ZIP 文件：条目头长度越界');
    }

    const name = utf8Decoder.decode(
      bytes.subarray(cursor + 46, cursor + 46 + nameLen),
    );
    entries.push({
      name,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    cursor = nextCursor;
  }

  return entries;
}

export async function extractZipEntryBytes(
  bytes: Uint8Array,
  entry: ZipEntryInfo,
  maxUncompressedBytes: number = DEFAULT_MAX_UNCOMPRESSED_BYTES,
): Promise<Uint8Array> {
  if (entry.uncompressedSize > maxUncompressedBytes) {
    throw new Error(
      `ZIP 条目 "${entry.name}" 声明的解压大小 (${entry.uncompressedSize} 字节) 超过安全限制 (${maxUncompressedBytes} 字节)`,
    );
  }

  const len = bytes.byteLength;
  const offset = entry.localHeaderOffset;
  if (offset < 0 || offset + 30 > len) {
    throw new Error(`ZIP 条目 "${entry.name}" 本地文件头偏移越界`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, len);
  if (view.getUint32(offset, true) !== SIG_LOCAL_FILE) {
    throw new Error(`ZIP 条目 "${entry.name}" 本地文件头签名无效`);
  }

  const localNameLen = view.getUint16(offset + 26, true);
  const localExtraLen = view.getUint16(offset + 28, true);
  const dataOffset = offset + 30 + localNameLen + localExtraLen;
  const dataEnd = dataOffset + entry.compressedSize;

  if (dataOffset < 0 || dataEnd < dataOffset || dataEnd > len) {
    throw new Error(`ZIP 条目 "${entry.name}" 压缩数据区间越界`);
  }

  const payload = bytes.subarray(dataOffset, dataEnd);

  if (entry.compressionMethod === 0) {
    if (payload.byteLength > maxUncompressedBytes) {
      throw new Error(
        `ZIP 条目 "${entry.name}" 实际大小 (${payload.byteLength} 字节) 超过安全限制 (${maxUncompressedBytes} 字节)`,
      );
    }
    return payload.slice();
  }

  if (entry.compressionMethod === 8) {
    if (typeof DecompressionStream !== 'function') {
      throw new Error(
        '当前运行环境不支持 DecompressionStream，无法解压 Deflate 压缩的 ZIP 文件',
      );
    }
    if (payload.byteLength === 0 && entry.uncompressedSize === 0) {
      return new Uint8Array(0);
    }

    let pos = 0;
    const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull(controller) {
        if (pos >= payload.byteLength) {
          controller.close();
          return;
        }
        const nextPos = Math.min(pos + DEFLATE_CHUNK_BYTES, payload.byteLength);
        controller.enqueue(payload.slice(pos, nextPos));
        pos = nextPos;
      },
    });

    const reader = source
      .pipeThrough(new DecompressionStream('deflate-raw'))
      .getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxUncompressedBytes) {
          await reader.cancel();
          throw new Error(
            `ZIP 条目 "${entry.name}" 实际解压大小超过安全限制 (${maxUncompressedBytes} 字节)`,
          );
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }

    const out = new Uint8Array(total);
    let outOffset = 0;
    for (const chunk of chunks) {
      out.set(chunk, outOffset);
      outOffset += chunk.byteLength;
    }
    return out;
  }

  throw new Error(
    `不支持的 ZIP 压缩方式 (${entry.compressionMethod})，仅支持 Store (0) 与 Deflate (8)`,
  );
}

export async function extractZipEntryText(
  bytes: Uint8Array,
  entry: ZipEntryInfo,
  maxUncompressedBytes?: number,
): Promise<string> {
  const raw = await extractZipEntryBytes(bytes, entry, maxUncompressedBytes);
  return utf8Decoder.decode(raw);
}
