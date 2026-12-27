/**
 * Native Messaging Protocol Handler
 *
 * Firefox native messaging uses:
 * - 4-byte unsigned integer (native byte order) for message length
 * - UTF-8 encoded JSON payload
 *
 * Max message sizes:
 * - Host → Extension: 1 MB
 * - Extension → Host: 10 MB accepted by this host (the protocol allows 4 GB)
 */

// Cap matches the MCP server's MAX_BUFFER_SIZE. No Claudezilla command needs
// more, and it keeps a buggy or hostile extension build from forcing the host
// to allocate huge buffers.
export const MAX_INBOUND_BYTES = 10 * 1024 * 1024;

const PREFIX_BYTES = 512;
const DISCARD_SLICE_BYTES = 65536;

/**
 * Find the request ID in the first bytes of a frame that cannot be parsed.
 * @param {Buffer} buffer - Start of the payload
 * @returns {string|null}
 */
function findRequestId(buffer) {
  const match = /"id":"([^"\\]{1,64})"/.exec(buffer.toString('utf-8', 0, PREFIX_BYTES));
  return match ? match[1] : null;
}

/**
 * Read one message.
 *
 * Errors with `recoverable: true` mean the bad frame was fully consumed, so the
 * caller can keep reading. Any other error leaves the stream unusable.
 *
 * @param {import('stream').Readable} input - Stream to read from
 * @returns {Promise<object|null>} Parsed JSON message, or null on EOF
 */
export async function readMessage(input = process.stdin) {
  // Read 4-byte length header
  const headerBuffer = await readBytes(input, 4);
  if (!headerBuffer) {
    return null; // EOF
  }

  // Parse length (native byte order = little-endian on most systems)
  const messageLength = headerBuffer.readUInt32LE(0);

  if (messageLength === 0) {
    return {};
  }

  if (messageLength > MAX_INBOUND_BYTES) {
    // Drain the payload before throwing: otherwise the next header would be
    // read from the middle of it.
    const prefix = await readBytes(input, PREFIX_BYTES);
    if (!prefix) {
      throw new Error('Unexpected EOF while reading message');
    }
    let remaining = messageLength - PREFIX_BYTES;
    while (remaining > 0) {
      const slice = await readBytes(input, Math.min(remaining, DISCARD_SLICE_BYTES));
      if (!slice) {
        throw new Error('Unexpected EOF while reading message');
      }
      remaining -= slice.length;
    }
    throw Object.assign(
      new Error(`Message too large: ${messageLength} bytes (max ${MAX_INBOUND_BYTES})`),
      {
        recoverable: true,
        code: 'MESSAGE_TOO_LARGE',
        messageLength,
        requestId: findRequestId(prefix),
      }
    );
  }

  // Read message payload
  const messageBuffer = await readBytes(input, messageLength);
  if (!messageBuffer) {
    throw new Error('Unexpected EOF while reading message');
  }

  // Parse JSON
  const messageText = messageBuffer.toString('utf-8');
  try {
    return JSON.parse(messageText);
  } catch (error) {
    throw Object.assign(new Error(`Invalid JSON from extension: ${error.message}`), {
      recoverable: true,
      code: 'INVALID_JSON',
      requestId: findRequestId(messageBuffer),
    });
  }
}

/**
 * Send a message to stdout
 * @param {object} message - Object to send as JSON
 */
export function sendMessage(message) {
  const messageText = JSON.stringify(message);
  const messageBuffer = Buffer.from(messageText, 'utf-8');

  // Check size limit (1 MB for host → extension)
  if (messageBuffer.length > 1024 * 1024) {
    throw new Error(`Message too large: ${messageBuffer.length} bytes (max 1 MB)`);
  }

  // Write 4-byte length header
  const headerBuffer = Buffer.alloc(4);
  headerBuffer.writeUInt32LE(messageBuffer.length, 0);

  process.stdout.write(headerBuffer);
  process.stdout.write(messageBuffer);
}

/**
 * Read exact number of bytes from a stream
 * @param {import('stream').Readable} input - Stream to read from
 * @param {number} count - Number of bytes to read
 * @returns {Promise<Buffer|null>} Buffer with bytes, or null on EOF
 */
function readBytes(input, count) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytesRead = 0;

    const onReadable = () => {
      while (bytesRead < count) {
        const chunk = input.read(count - bytesRead);
        if (chunk === null) {
          // Not enough data yet, wait for more
          return;
        }
        chunks.push(chunk);
        bytesRead += chunk.length;
      }

      cleanup();
      resolve(Buffer.concat(chunks));
    };

    const onEnd = () => {
      cleanup();
      if (bytesRead === 0) {
        resolve(null); // Clean EOF
      } else {
        reject(new Error(`Unexpected EOF: expected ${count} bytes, got ${bytesRead}`));
      }
    };

    const onError = (err) => {
      cleanup();
      reject(err);
    };

    const cleanup = () => {
      input.removeListener('readable', onReadable);
      input.removeListener('end', onEnd);
      input.removeListener('error', onError);
    };

    input.on('readable', onReadable);
    input.on('end', onEnd);
    input.on('error', onError);

    // Try reading immediately in case data is already available
    onReadable();
  });
}
