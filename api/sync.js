import { put, list, del } from "@vercel/blob";
import { createHash } from "node:crypto";

function deriveVaultKey(syncCode, syncPin) {
  const normalized = `${syncCode.trim().toLowerCase()}:${syncPin.trim()}:atelier-nam-v3`;
  return createHash("sha256").update(normalized).digest("hex");
}

function sanitizeMediaId(id) {
  if (!id || typeof id !== "string") return null;
  const cleaned = id.trim();
  if (!/^[a-zA-Z0-9_-]{3,80}$/.test(cleaned)) return null;
  return cleaned;
}

async function findExactBlob(pathname) {
  const { blobs } = await list({ prefix: pathname, limit: 10 });
  return blobs.find((b) => b.pathname === pathname) || null;
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return res.status(503).json({
      error:
        "Chưa kết nối Vercel Blob Storage. Vào Vercel Project → tab Storage → Create Database → Blob, sau đó Redeploy.",
    });
  }

  try {
    const syncCode = String(req.headers["x-sync-code"] || "");
    const syncPin = String(req.headers["x-sync-pin"] || "");

    if (syncCode.trim().length < 3 || syncPin.trim().length < 4) {
      return res.status(401).json({
        error: "Mã đồng bộ phải từ 3 ký tự và mã PIN từ 4 ký tự trở lên.",
      });
    }

    const vaultHash = deriveVaultKey(syncCode, syncPin);
    const action = String(req.query?.action || "pull");
    const manifestPath = `vault/${vaultHash}/manifest.json`;

    // 1. PULL MANIFEST
    if (req.method === "GET" && action === "pull") {
      const blob = await findExactBlob(manifestPath);
      if (!blob) {
        return res.status(200).json({ exists: false, manifest: null });
      }
      const r = await fetch(blob.url, { cache: "no-store" });
      if (!r.ok) {
        return res.status(200).json({ exists: false, manifest: null });
      }
      const manifest = await r.json();
      return res.status(200).json({ exists: true, manifest });
    }

    // 2. DOWNLOAD SINGLE MEDIA PHOTO
    if (req.method === "GET" && action === "media") {
      const mediaId = sanitizeMediaId(req.query?.id);
      if (!mediaId) {
        return res.status(400).json({ error: "Invalid media id" });
      }
      const mediaPath = `vault/${vaultHash}/media/${mediaId}.txt`;
      const blob = await findExactBlob(mediaPath);
      if (!blob) {
        return res.status(404).json({ error: "Media not found" });
      }
      const r = await fetch(blob.url, { cache: "no-store" });
      const dataUrl = await r.text();
      return res.status(200).json({ id: mediaId, dataUrl });
    }

    // 3. PUSH MANIFEST
    if (req.method === "POST" && action === "push") {
      const payload = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
      if (!payload || typeof payload !== "object") {
        return res.status(400).json({ error: "Invalid manifest payload" });
      }

      const manifestToSave = {
        version: 3,
        updatedAt: Date.now(),
        wardrobe: Array.isArray(payload.wardrobe) ? payload.wardrobe : [],
        favorites: Array.isArray(payload.favorites) ? payload.favorites : [],
        history: Array.isArray(payload.history) ? payload.history.slice(0, 20) : [],
      };

      await put(manifestPath, JSON.stringify(manifestToSave), {
        access: "public",
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: "application/json; charset=utf-8",
      });

      return res.status(200).json({ ok: true, updatedAt: manifestToSave.updatedAt });
    }

    // 4. UPLOAD SINGLE COMPRESSED MEDIA PHOTO
    if (req.method === "POST" && action === "upload-media") {
      const mediaId = sanitizeMediaId(req.query?.id);
      if (!mediaId) {
        return res.status(400).json({ error: "Invalid media id" });
      }

      const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
      const dataUrl = typeof body?.dataUrl === "string" ? body.dataUrl : "";
      if (!dataUrl.startsWith("data:image/")) {
        return res.status(400).json({ error: "Invalid image dataUrl" });
      }
      if (dataUrl.length > 3_000_000) {
        return res.status(413).json({ error: "Ảnh quá lớn sau khi nén (tối đa ~2MB)." });
      }

      const mediaPath = `vault/${vaultHash}/media/${mediaId}.txt`;
      await put(mediaPath, dataUrl, {
        access: "public",
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: "text/plain; charset=utf-8",
      });

      return res.status(200).json({ ok: true, id: mediaId });
    }

    // 5. DELETE MEDIA PHOTO
    if (req.method === "DELETE" && action === "delete-media") {
      const mediaId = sanitizeMediaId(req.query?.id);
      if (!mediaId) {
        return res.status(400).json({ error: "Invalid media id" });
      }
      const mediaPath = `vault/${vaultHash}/media/${mediaId}.txt`;
      const blob = await findExactBlob(mediaPath);
      if (blob) {
        await del(blob.url);
      }
      return res.status(200).json({ ok: true, deleted: mediaId });
    }

    return res.status(405).json({ error: "Unsupported action or method" });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Sync server error";
    return res.status(500).json({ error: message });
  }
}
