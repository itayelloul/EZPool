import { createHash, createHmac } from 'crypto';
import { hmacSha256, sha256, signRequest, toHex, utf8 } from './hmac';

test('sha256 matches Node for empty, short, block-boundary and long inputs', () => {
  for (const s of ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'x'.repeat(1000)]) {
    expect(toHex(sha256(utf8(s)))).toBe(createHash('sha256').update(s).digest('hex'));
  }
});

test('hmac-sha256 matches Node, including keys longer than one block', () => {
  for (const key of ['secret', 'k'.repeat(64), 'k'.repeat(100)]) {
    expect(toHex(hmacSha256(utf8(key), utf8('message')))).toBe(createHmac('sha256', key).update('message').digest('hex'));
  }
});

test('request signature covers time, method, path and body', () => {
  const sig = signRequest('s3cret', 1781000000000, 'post', '/api/dose', '{"chem":"chlorine","ml":300}');
  expect(sig).toBe(createHmac('sha256', 's3cret')
    .update('1781000000000\nPOST /api/dose\n{"chem":"chlorine","ml":300}').digest('hex'));
  expect(signRequest('s3cret', 1781000000000, 'POST', '/api/cal/ph', '{"chem":"chlorine","ml":300}')).not.toBe(sig);
});
