/**
 * Rotas de upload (porta de backend/src/routes/uploads.ts → Cloudflare R2).
 *
 * Multer (disco local) → formData + R2:
 * - Mesmo campo "file", mesmo limite 5MB, mesmos tipos (ext + mimetype).
 * - Mesmo formato de nome: `file-<timestamp>-<random><ext>` (multer usava
 *   `fieldname-uniqueSuffix+extname`; fieldname é sempre "file").
 * - Mesma resposta: { message, filename, path, url } com url relativa
 *   `/uploads/<filename>` — servida pelo handler GET de uploadsStatic.
 * - Content-type é persistido no objeto R2 (httpMetadata) para o GET devolver.
 */
import { Hono } from 'hono';
import { authenticate, requireAdmin } from '../middleware';
import type { AppEnv } from '../types';

const router = new Hono<AppEnv>();

const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5MB (multer limits.fileSize do backend)
const ALLOWED_EXTENSIONS = new Set(['jpeg', 'jpg', 'png', 'webp', 'pdf', 'pfx', 'p12']);

// Browsers variam o mimetype de certificados (x-pkcs12, octet-stream, vazio).
// A extensão é o filtro autoritativo (mesma semântica do fileFilter do multer).
const ALLOWED_MIME_RE = /^(image\/(jpeg|png|webp)|application\/(pdf|pfx|x-pkcs12|pkcs12|octet-stream)|)$/;

const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
};

// Upload de arquivo único
router.post('/', authenticate, requireAdmin, async (c) => {
  try {
    const contentType = c.req.header('content-type') || '';
    if (!contentType.includes('multipart/form-data')) {
      return c.json(
        { error: 'Envie o arquivo como multipart/form-data (campo "file")' },
        400,
      );
    }

    const formData = await c.req.formData();
    const file = formData.get('file');

    if (!file || typeof file === 'string') {
      return c.json({ error: 'Nenhum arquivo enviado' }, 400);
    }

    const ext = extensionOf(file.name);
    if (!ALLOWED_EXTENSIONS.has(ext) || !ALLOWED_MIME_RE.test(file.type)) {
      return c.json(
        { error: 'Apenas imagens, PDFs e certificados são permitidos!' },
        400,
      );
    }

    if (file.size > MAX_FILE_SIZE) {
      return c.json({ error: 'Arquivo muito grande (limite de 5MB)' }, 400);
    }

    const filename = `file-${Date.now()}-${Math.round(Math.random() * 1e9)}.${ext}`;
    const fileUrl = `/uploads/${filename}`;

    await c.env.UPLOADS.put(filename, file.stream(), {
      httpMetadata: { contentType: file.type || 'application/octet-stream' },
    });

    return c.json({
      message: 'Arquivo enviado com sucesso',
      filename,
      path: fileUrl,
      url: fileUrl,
    });
  } catch (error: any) {
    console.error('Upload error:', error);
    return c.json({ error: error.message || 'Erro ao processar upload' }, 500);
  }
});

export { router as uploadRoutes };
