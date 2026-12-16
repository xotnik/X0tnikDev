import { handleUpload } from '@vercel/blob/client';

export default async function handler(request, response) {
  if (request.method !== 'POST') return response.status(405).json({ error: 'Method not allowed' });
  const backend = process.env.GAMEHOST_BACKEND_URL;
  const authorization = request.headers.authorization || '';
  if (!backend || !authorization.startsWith('Bearer ')) {
    return response.status(401).json({ error: 'Authentication or GAMEHOST_BACKEND_URL is not configured' });
  }

  try {
    const check = await fetch(new URL('/api/me', backend), {
      headers: { Authorization: authorization }
    });
    if (!check.ok) return response.status(401).json({ error: 'Invalid or expired session' });

    const jsonResponse = await handleUpload({
      body: request.body,
      request,
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        if (!pathname || pathname.includes('..') || pathname.startsWith('/')) {
          throw new Error('Invalid storage path');
        }
        return {
          allowedContentTypes: [
            'application/zip', 'application/gzip', 'application/x-tar',
            'application/octet-stream', 'text/plain', 'application/json'
          ],
          maximumSizeInBytes: 100 * 1024 * 1024,
          tokenPayload: JSON.stringify({ userId: (await check.json()).id })
        };
      },
      onUploadCompleted: async () => {}
    });
    return response.status(200).json(jsonResponse);
  } catch (error) {
    return response.status(400).json({ error: error.message || 'Upload failed' });
  }
}
