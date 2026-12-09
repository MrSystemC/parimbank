import assert from 'node:assert/strict';
import { ticketDisplayNumber } from './miniapp/ticket-number.mjs';

assert.equal(ticketDisplayNumber(4), '4');
assert.equal(ticketDisplayNumber('0004'), '0004');
assert.equal(ticketDisplayNumber({ id: 'test-004', number: 4, ticketNumber: 4, createdAt: '2026-12-08T00:00:00Z' }), '4');
assert.equal(ticketDisplayNumber({ ticketNumber: 12 }), '12');
assert.equal(ticketDisplayNumber({ ticket_number: 'A-007' }), 'A-007');
assert.equal(ticketDisplayNumber({ serialNumber: 9 }), '9');
assert.equal(ticketDisplayNumber({ ticket: { number: 15 } }), '15');
assert.equal(ticketDisplayNumber({ id: 'internal-id' }), '—');
assert.equal(ticketDisplayNumber({ number: { value: 4 } }), '—');
assert.equal(ticketDisplayNumber(null), '—');
assert.equal(ticketDisplayNumber([]), '—');
assert.equal(ticketDisplayNumber(-1), '—');
assert.equal(ticketDisplayNumber(1.5), '—');

console.log('PASS Mini App and Telegram ticket number normalization.');
