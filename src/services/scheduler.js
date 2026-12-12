import { pool, withTransaction } from '../db.js';

let tickInProgress = false;

// Announcements continue to publish on schedule. Push delivery is disabled for now;
// Android clients no longer register Firebase Cloud Messaging tokens.
async function publishDueAnnouncements() {
  await withTransaction(async (client) => {
    await client.query(
      `UPDATE announcements
       SET status='EXPIRED',updated_at=now()
       WHERE status='SCHEDULED' AND expires_at IS NOT NULL AND expires_at <= now()`,
    );
    const due = await client.query(
      `SELECT id,business_id
       FROM announcements
       WHERE status='SCHEDULED' AND publish_at <= now()
         AND (expires_at IS NULL OR expires_at > now())
       ORDER BY publish_at ASC
       LIMIT 50
       FOR UPDATE SKIP LOCKED`,
    );
    for (const announcement of due.rows) {
      const updated = await client.query(
        `UPDATE announcements
         SET status='PUBLISHED',published_at=now(),updated_at=now(),
             send_push_notification=FALSE,push_enqueued_at=NULL
         WHERE id=$1 AND status='SCHEDULED'
         RETURNING id`,
        [announcement.id],
      );
      if (!updated.rowCount) continue;
      await client.query(
        `INSERT INTO audit_logs (business_id,action,entity_type,entity_id,metadata)
         VALUES ($1,'ANNOUNCEMENT_PUBLISHED','announcement',$2,$3::jsonb)`,
        [announcement.business_id, announcement.id, JSON.stringify({
          scheduled: true,
          pushRequested: false,
          pushDelivered: false,
          pushDisabled: true,
          delivery: 'in_app_only',
        })],
      );
    }

    const expiredPublished = await client.query(
      `UPDATE announcements
       SET status='EXPIRED',updated_at=now()
       WHERE status='PUBLISHED' AND expires_at IS NOT NULL AND expires_at <= now()
       RETURNING id`,
    );
    if (expiredPublished.rowCount) {
      await client.query(
        `UPDATE push_outbox
         SET status='DEAD',last_error='Aviso vencido',updated_at=now()
         WHERE announcement_id = ANY($1::uuid[])
           AND status IN ('PENDING','SENDING')`,
        [expiredPublished.rows.map((row) => row.id)],
      );
    }

    // Pending notifications cannot be delivered while push support is disabled.
    await client.query(
      `UPDATE push_outbox
       SET status='DEAD',locked_until=NULL,last_error='Notificaciones push deshabilitadas',updated_at=now()
       WHERE status IN ('PENDING','SENDING')`,
    );
  });
}

export async function schedulerTick() {
  if (tickInProgress) return;
  tickInProgress = true;
  try {
    await publishDueAnnouncements();
  } catch (error) {
    console.error(JSON.stringify({
      level: 'error',
      message: 'Falló un ciclo del planificador.',
      errorCode: error?.code,
      errorName: error?.name,
    }));
  } finally {
    tickInProgress = false;
  }
}

export function startScheduler() {
  const interval = Math.max(1000, Number(process.env.SCHEDULER_INTERVAL_MS || 5000));
  const timer = setInterval(() => { void schedulerTick(); }, interval);
  timer.unref();
  void schedulerTick();
  console.log(JSON.stringify({
    level: 'info',
    message: 'Planificador de avisos iniciado.',
    intervalMs: interval,
    pushConfigured: false,
  }));
  return () => clearInterval(timer);
}

export function isPushConfigured() {
  return false;
}
