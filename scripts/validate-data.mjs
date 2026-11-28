import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const payload = JSON.parse(fs.readFileSync(path.join(root, "data", "questions.json"), "utf8"));
const questions = payload.questions;
const errors = [];

if (!Array.isArray(questions)) errors.push("questions 必須是陣列");
if (payload.meta?.total !== questions.length) errors.push("meta.total 與題目數不一致");

const ids = new Set();
const globalNumbers = new Set();
const chapterCounts = new Map();

for (const [index, question] of questions.entries()) {
  const label = question?.id || `index ${index}`;
  if (typeof question?.id !== "string" || !question.id) errors.push(`${label}: 缺少 id`);
  if (ids.has(question?.id)) errors.push(`${label}: id 重複`);
  ids.add(question?.id);
  if (!Number.isInteger(question?.globalNo)) errors.push(`${label}: globalNo 不是整數`);
  if (globalNumbers.has(question?.globalNo)) errors.push(`${label}: globalNo 重複`);
  globalNumbers.add(question?.globalNo);
  if (!Number.isInteger(question?.sourceNo) || question.sourceNo < 1) errors.push(`${label}: sourceNo 無效`);
  if (typeof question?.chapterId !== "string" || !question.chapterId) errors.push(`${label}: 缺少 chapterId`);
  if (typeof question?.text !== "string" || !question.text.trim()) errors.push(`${label}: 題幹空白`);
  if (!Array.isArray(question?.options) || question.options.length !== 4) errors.push(`${label}: 選項不是 4 個`);
  if (Array.isArray(question?.options) && question.options.some((option) => typeof option !== "string" || !option.trim())) errors.push(`${label}: 有空白選項`);
  if (!Number.isInteger(question?.answerIndex) || question.answerIndex < 0 || question.answerIndex > 3) errors.push(`${label}: 答案索引無效`);
  if (!["A", "B", "C", "D"].includes(question?.answer)) errors.push(`${label}: 答案字母無效`);
  if (question?.answer !== "ABCD"[question?.answerIndex]) errors.push(`${label}: answer 與 answerIndex 不對應`);
  if (typeof question?.reference !== "string") errors.push(`${label}: reference 必須是字串`);
  if (typeof question?.explanation !== "string") errors.push(`${label}: explanation 必須是字串`);
  if (!question.reference && !question.explanation) errors.push(`${label}: 缺少條文依據或說明`);
  chapterCounts.set(question.chapterId, (chapterCounts.get(question.chapterId) || 0) + 1);
}

for (let index = 0; index < questions.length; index += 1) {
  if (questions[index].globalNo !== index + 1) {
    errors.push(`globalNo 必須由 1 連續排列；第 ${index + 1} 筆為 ${questions[index].globalNo}`);
    break;
  }
}

for (const chapter of payload.meta?.chapters || []) {
  const actual = chapterCounts.get(chapter.id) || 0;
  if (actual !== chapter.count) errors.push(`${chapter.id}: meta 題數 ${chapter.count}，實際 ${actual}`);
}

if (errors.length) {
  console.error(`題庫檢查失敗（${errors.length} 項）：`);
  errors.slice(0, 30).forEach((error) => console.error(`- ${error}`));
  process.exitCode = 1;
} else {
  console.log(`題庫檢查通過：${questions.length} 題，${payload.meta.chapters.length} 個法例範圍。`);
  console.log(`答案：${payload.meta.answerCount}，條文依據：${payload.meta.referenceCount}，PDF 說明：${payload.meta.explanationCount}`);
}
