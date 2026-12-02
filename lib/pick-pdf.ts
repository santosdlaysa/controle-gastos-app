import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";

import { MAX_PDF_BYTES, PdfTooLargeError, type PickedPdf } from "./pdf-file";

export { PdfTooLargeError, type PickedPdf };

/**
 * Escolhe um PDF no aparelho (Android/iOS) e devolve o conteúdo em base64.
 * null = o usuário cancelou. O arquivo fica só na cache do sistema.
 */
export async function pickPdf(): Promise<PickedPdf | null> {
  const result = await DocumentPicker.getDocumentAsync({ type: "application/pdf", copyToCacheDirectory: true });
  if (result.canceled || !result.assets?.[0]) return null;
  const asset = result.assets[0];
  if (asset.size != null && asset.size > MAX_PDF_BYTES) throw new PdfTooLargeError();
  const base64 = await new File(asset.uri).base64();
  return { name: asset.name, base64 };
}
