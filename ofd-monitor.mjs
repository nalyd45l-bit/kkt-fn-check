// Narrow server-to-server read-only interface for the owner's imported OFD data.
import { createHash as ofdHash, timingSafeEqual as ofdEqual } from 'node:crypto';

const OFD_MONITOR_LIMIT = 100;
const ofdReply = (data, status = 200) => Response.json(data, {
  status, headers: {'cache-control': 'no-store'}
});
const ofdInnPattern = /^(?:[0-9]{10}|[0-9]{12})$/;
const ofdNumberPattern = /^[0-9]{1,50}$/;

export async function monitorOfdResponse(request, db, admin, secret) {
  if (request.method !== 'POST') return ofdReply({}, 405);
  // A separate service credential, not the site password or browser pairing key.
  if (!admin || typeof secret !== 'string' || !/^[a-f0-9]{64}$/.test(secret)) {
    return ofdReply({}, 503);
  }
  const supplied = request.headers.get('authorization') || '';
  if (!/^Bearer [a-f0-9]{64}$/.test(supplied) || !ofdEqual(
    ofdHash('sha256').update(supplied.slice(7)).digest(),
    ofdHash('sha256').update(secret).digest()
  )) return ofdReply({}, 401);
  try {
    const body = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) return ofdReply({}, 400);
    const byInn = typeof body.inn === 'string' && ofdInnPattern.test(body.inn);
    const bySerial = typeof body.serial === 'string' && ofdNumberPattern.test(body.serial);
    if (byInn === bySerial || Object.keys(body).length !== 1) return ofdReply({}, 400);
    const where = byInn ? 'p.inn = ?' : '(p.serial = ? OR p.serial = ?)';
    const params = byInn ? [body.inn] : [body.serial, 'kkt:' + body.serial];
    const rows = db.query(`
      SELECT p.serial,p.inn,n.name,m.model,
        EXISTS(SELECT 1 FROM ofd_pairs q WHERE q.chat=p.chat AND q.serial=p.serial AND q.inn<>p.inn) AS ambiguous
      FROM ofd_pairs p
      LEFT JOIN ofd_names n ON n.chat=p.chat AND n.serial=p.serial AND n.inn=p.inn
      LEFT JOIN ofd_models m ON m.chat=p.chat AND m.serial=p.serial
      WHERE p.chat=? AND ${where}
      ORDER BY p.serial,p.inn LIMIT ?
    `).all(String(admin), ...params, OFD_MONITOR_LIMIT + 1);
    const result = rows.slice(0, OFD_MONITOR_LIMIT).flatMap(row => {
      const kind = row.serial.startsWith('kkt:') ? 'kkt' : 'fn';
      const serial = kind === 'kkt' ? row.serial.slice(4) : row.serial;
      if (!ofdInnPattern.test(row.inn) || !(kind === 'fn' ? /^[0-9]{16}$/ : ofdNumberPattern).test(serial)) return [];
      const ambiguous = Boolean(row.ambiguous);
      return [{kind, serial, inn: row.inn, ambiguous,
        name: typeof row.name === 'string' ? row.name.slice(0, 300) : null,
        model: !ambiguous && typeof row.model === 'string' ? row.model.slice(0, 200) : null}];
    });
    return ofdReply({matches: result, truncated: rows.length > OFD_MONITOR_LIMIT});
  } catch {
    return ofdReply({}, 400);
  }
}
