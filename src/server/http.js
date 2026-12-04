import { HTTP_STATUS } from './constants.js';

/** @typedef {import('node:http').IncomingMessage} IncomingMessage */
/** @typedef {import('node:http').ServerResponse} ServerResponse */

const JSON_TYPE_RE = /^application\/json(?:\s*;\s*charset=utf-8)?$/i;

export class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   * @param {Record<string, string>} [headers]
   */
  constructor(status, code, message, headers = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

/**
 * @param {ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 */
export function sendJson(res, status, body) {
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length,
  });
  res.end(payload);
}

/**
 * @param {ServerResponse} res
 * @param {string} contentType
 * @param {Buffer} bytes
 */
export function sendBytes(res, contentType, bytes) {
  res.writeHead(HTTP_STATUS.OK, {
    'Content-Type': contentType,
    'Content-Length': bytes.length,
  });
  res.end(bytes);
}

/**
 * @param {ServerResponse} res
 * @param {number} status
 * @param {Record<string, string>} [headers]
 */
export function sendEmpty(res, status, headers = {}) {
  res.writeHead(status, headers);
  res.end();
}

/**
 * @param {ServerResponse} res
 * @param {HttpError} err
 */
export function sendError(res, err) {
  const payload = Buffer.from(JSON.stringify({ error: { code: err.code, message: err.message } }));
  res.writeHead(err.status, {
    ...err.headers,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length,
  });
  res.end(payload);
}

/**
 * @param {IncomingMessage} req
 * @param {{limit: number}} options
 */
export function assertBodyAllowed(req, { limit }) {
  const length = req.headers['content-length'];
  const hasBody =
    (length !== undefined && Number(length) > 0) || 'transfer-encoding' in req.headers;
  if (!hasBody) {
    return;
  }
  if (!JSON_TYPE_RE.test(req.headers['content-type'] ?? '')) {
    throw new HttpError(
      HTTP_STATUS.UNSUPPORTED_MEDIA_TYPE,
      'unsupported_media_type',
      'Content-Type must be application/json',
    );
  }
  if (Number(length) > limit) {
    throw new HttpError(
      HTTP_STATUS.PAYLOAD_TOO_LARGE,
      'payload_too_large',
      'Request body is too large',
    );
  }
}

/**
 * Reads without breaking out of a `for await` loop, which would destroy the socket before the
 * 413 response could be sent.
 * @param {IncomingMessage} req
 * @param {{limit: number}} options
 * @returns {Promise<unknown>}
 */
export function readJson(req, { limit }) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;

    /** @param {Buffer} chunk */
    function onData(chunk) {
      size += chunk.length;
      if (size <= limit) {
        chunks.push(chunk);
        return;
      }
      req.off('data', onData);
      req.off('end', onEnd);
      reject(
        new HttpError(
          HTTP_STATUS.PAYLOAD_TOO_LARGE,
          'payload_too_large',
          'Request body is too large',
        ),
      );
    }

    function onEnd() {
      if (size === 0) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(
          new HttpError(HTTP_STATUS.BAD_REQUEST, 'invalid_json', 'Request body is not valid JSON'),
        );
      }
    }

    req.on('data', onData);
    req.once('end', onEnd);
    req.once('error', reject);
  });
}
