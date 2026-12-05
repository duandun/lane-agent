import { readFile } from 'node:fs/promises';
import path from 'node:path';

/** Excel 单元格转成可读文本；日期只保留日期部分。 */
function cell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value);
}

/**
 * 按扩展名抽取 PDF / Word(.docx) / Excel(.xlsx) 正文；其它文件返回 null，
 * 由调用方按 UTF-8 文本读取。旧版 .doc/.xls 明确报错，避免返回乱码。
 */
export async function extractDocumentText(file: string): Promise<string | null> {
  const ext = path.extname(file).toLowerCase();

  if (ext === '.pdf') {
    const { extractText, getDocumentProxy } = await import('unpdf');
    const data = await readFile(file);
    // PDF.js 会接管传入的二进制，用独立副本避免 Buffer 池被 detach。
    const pdf = await getDocumentProxy(new Uint8Array(data));
    return (await extractText(pdf, { mergePages: true })).text;
  }

  if (ext === '.docx') {
    const mammoth = await import('mammoth');
    return (await mammoth.extractRawText({ buffer: await readFile(file) })).value;
  }

  if (ext === '.xlsx') {
    const { default: readXlsxFile } = await import('read-excel-file/node');
    const sheets = await readXlsxFile(await readFile(file), { trim: true });
    return sheets
      .map(
        ({ sheet, data }) =>
          `## ${sheet}\n${data.map((row) => row.map(cell).join('\t')).join('\n')}`
      )
      .join('\n\n');
  }

  if (ext === '.doc' || ext === '.xls') {
    throw new Error(`不支持旧版 ${ext} 格式，请先另存为 ${ext === '.doc' ? '.docx' : '.xlsx'}`);
  }

  return null;
}
