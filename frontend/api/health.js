import { neon } from '@neondatabase/serverless';

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const checks = { api: 'ok', database: 'not_configured', storage: process.env.BLOB_READ_WRITE_TOKEN ? 'configured' : 'not_configured' };
  try {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is missing');
    const sql = neon(process.env.DATABASE_URL);
    await sql`SELECT 1`;
    checks.database = 'ok';
    return res.status(200).json({ status: 'ok', checks, timestamp: new Date().toISOString() });
  } catch (error) {
    checks.database = 'error';
    return res.status(503).json({ status: 'degraded', checks, error: error.message });
  }
}
