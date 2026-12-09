/**
 * Convert supported ticket payload shapes into a safe display label.
 * Ticket APIs may return either a primitive number or a structured record.
 */
export function ticketDisplayNumber(ticket) {
  if (typeof ticket === 'string') return ticket.trim() || '—';
  if (typeof ticket === 'number') return Number.isSafeInteger(ticket) && ticket >= 0 ? String(ticket) : '—';
  if (!ticket || typeof ticket !== 'object' || Array.isArray(ticket)) return '—';

  const values = [
    ticket.number,
    ticket.ticketNumber,
    ticket.ticket_number,
    ticket.serialNumber,
    ticket.serial_number,
    ticket.code,
    ticket.ticket?.number,
    ticket.ticket?.ticketNumber,
  ];

  for (const value of values) {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 64);
  }
  return '—';
}
