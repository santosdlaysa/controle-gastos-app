import * as DocumentPicker from "expo-document-picker";

import { MAX_PDF_BYTES, PdfTooLargeError, type PickedPdf } from "./pdf-file";

export { PdfTooLargeError, type PickedPdf };

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Web: o seletor do expo-document-picker usa um <input type="file">; o
 * conteúdo é lido do File no navegador. null = o usuário cancelou.
 */
export async function pickPdf(): Promise<PickedPdf | null> {
  const result = await DocumentPicker.getDocumentAsync({ type: "application/pdf", base64: false });
  if (result.canceled || !result.assets?.[0]) return null;
  const asset = result.assets[0];
  const file = asset.file;
  const size = file?.size ?? asset.size;
  if (size != null && size > MAX_PDF_BYTES) throw new PdfTooLargeError();
  const buffer = file ? await file.arrayBuffer() : await (await fetch(asset.uri)).arrayBuffer();
  return { name: asset.name, base64: arrayBufferToBase64(buffer) };
}
