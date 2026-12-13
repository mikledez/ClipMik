import { describe, expect, it } from 'vitest';

import { checkRequest, isLoopbackHost } from '../src/server/guard';

function verdict(method: string, host: string | null, origin: string | null) {
  return checkRequest({ method, host, origin });
}

describe('isLoopbackHost', () => {
  it('accepts loopback addresses with or without ports', () => {
    expect(isLoopbackHost('127.0.0.1:3000')).toBe(true);
    expect(isLoopbackHost('localhost:3000')).toBe(true);
    expect(isLoopbackHost('[::1]:3000')).toBe(true);
  });

  it('rejects foreign, missing, and rebinding-style hosts', () => {
    expect(isLoopbackHost('evil.example:3000')).toBe(false);
    expect(isLoopbackHost(null)).toBe(false);
    expect(isLoopbackHost('127.0.0.1.evil.example')).toBe(false);
  });
});

describe('checkRequest', () => {
  it('allows loopback hosts', () => {
    expect(verdict('GET', '127.0.0.1:3000', null)).toEqual({ ok: true });
    expect(verdict('GET', 'localhost:3000', null)).toEqual({ ok: true });
    expect(verdict('GET', '[::1]:3000', null)).toEqual({ ok: true });
  });

  it('rejects a non-loopback host with 421', () => {
    expect(verdict('GET', 'evil.example:3000', null)).toMatchObject({
      ok: false,
      status: 421,
    });
    expect(verdict('GET', null, null)).toMatchObject({ ok: false, status: 421 });
    expect(verdict('GET', '127.0.0.1.evil.example', null)).toMatchObject({
      ok: false,
      status: 421,
    });
  });

  it('allows a same-host POST with a matching Origin', () => {
    expect(
      verdict('POST', '127.0.0.1:3000', 'http://127.0.0.1:3000'),
    ).toEqual({ ok: true });
  });

  it('rejects a cross-origin POST with 403', () => {
    expect(
      verdict('POST', '127.0.0.1:3000', 'https://evil.example'),
    ).toMatchObject({ ok: false, status: 403 });
  });

  it('allows a POST without an Origin header', () => {
    expect(verdict('POST', '127.0.0.1:3000', null)).toEqual({ ok: true });
  });

  it('allows a GET with a foreign Origin', () => {
    expect(
      verdict('GET', '127.0.0.1:3000', 'https://evil.example'),
    ).toEqual({ ok: true });
  });

  it('rejects an invalid Origin on a state-changing request with 403', () => {
    expect(verdict('POST', '127.0.0.1:3000', 'not a url')).toMatchObject({
      ok: false,
      status: 403,
    });
  });
});
