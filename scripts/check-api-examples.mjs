// Kiểm các ví dụ JSON/SSE trong docs/doi-khang: parse được và đúng schema hợp đồng.
// Nguồn schema: aitc-tournament api/internal/rag/contract.go (QueryRequest, QueryResponse, Citation)
// và docs/rag-api.md §2, §2.4, §2.6. Chạy: node scripts/check-api-examples.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const dir = 'docs/doi-khang';
const errors = [];
let checked = 0;

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const type = (v, t) => (t === 'array' ? Array.isArray(v) : t === 'object' ? isObj(v) : t === 'integer' ? Number.isInteger(v) : typeof v === t);

// Schema nhẹ: {required: {khoá: kiểu}, optional: {khoá: kiểu}, strict: true thì cấm khoá lạ}
function check(where, v, s) {
  if (!isObj(v)) return errors.push(`${where}: không phải object`);
  for (const [k, t] of Object.entries(s.required ?? {})) {
    if (!(k in v)) errors.push(`${where}: thiếu "${k}"`);
    else if (!type(v[k], t)) errors.push(`${where}: "${k}" phải là ${t}`);
  }
  for (const [k, t] of Object.entries(s.optional ?? {})) {
    if (k in v && !type(v[k], t)) errors.push(`${where}: "${k}" phải là ${t}`);
  }
  if (s.strict) {
    const known = new Set([...Object.keys(s.required ?? {}), ...Object.keys(s.optional ?? {})]);
    for (const k of Object.keys(v)) if (!known.has(k)) errors.push(`${where}: khoá lạ "${k}"`);
  }
}

const CITATION = {
  strict: true,
  optional: { doc_id: 'string', title: 'string', article: 'string', clause: 'string', page: 'integer', quote: 'string', modality: 'string', bbox: 'array' },
};
function checkCitations(where, list) {
  list.forEach((c, i) => {
    if (typeof c === 'string') return;
    check(`${where} citations[${i}]`, c, CITATION);
    if (c.modality !== undefined && !['text', 'image', 'table'].includes(c.modality)) errors.push(`${where} citations[${i}]: modality lạ`);
    if (c.bbox && !(c.bbox.length === 4 && c.bbox.every((n) => typeof n === 'number' && n >= 0 && n <= 1))) errors.push(`${where} citations[${i}]: bbox phải là 4 số 0..1`);
  });
}
const USAGE = { required: { role: 'string', model_id: 'string', prompt_tokens: 'integer', completion_tokens: 'integer' }, optional: { latency_ms: 'integer' } };
const ANSWER = {
  strict: true,
  required: { answer: 'string', citations: 'array' },
  optional: { conclusion: 'string', abstain: 'boolean', confidence: 'number', trace: 'object' },
};
function checkAnswer(where, v, { done = false } = {}) {
  check(where, v, done ? { ...ANSWER, required: { answer: 'string' }, optional: { ...ANSWER.optional, citations: 'array' } } : ANSWER);
  if (Array.isArray(v.citations)) checkCitations(where, v.citations);
  if (typeof v.conclusion === 'string' && [...v.conclusion].length > 300) errors.push(`${where}: conclusion > 300 ký tự`);
  if (typeof v.confidence === 'number' && (v.confidence < 0 || v.confidence > 1)) errors.push(`${where}: confidence ngoài 0..1`);
  if (v.trace) {
    check(`${where} trace`, v.trace, { strict: true, optional: { pipeline_id: 'string', calls: 'array', passages: 'array', external_calls: 'integer' } });
    (v.trace.calls ?? []).forEach((c, i) => check(`${where} trace.calls[${i}]`, c, USAGE));
  }
}
const REQUEST = {
  strict: true,
  required: { query: 'string', history: 'array', params: 'object', stream: 'boolean', request_id: 'string' },
  optional: { session_id: 'string', attempt: 'integer', file_ids: 'array', images: 'array' },
};
const CHAT_REQ = { required: { model: 'string', messages: 'array' }, optional: { stream: 'boolean', stream_options: 'object', max_tokens: 'integer', temperature: 'number' } };

// Quy tắc theo trang + tiêu đề khối (title="..."); khối không có quy tắc chỉ cần parse được.
const rules = {
  'c3-vong-3': {
    'Request: BGK hỏi, phiên nhiều lượt': (w, v) => check(w, v, REQUEST),
    'Request: public test': (w, v) => check(w, v, REQUEST),
    'Request: có ảnh và tệp BGK': (w, v) => {
      check(w, v, REQUEST);
      v.images.forEach((im, i) => check(`${w} images[${i}]`, im, { strict: true, required: { name: 'string', mime: 'string', data_base64: 'string' } }));
    },
    'Phản hồi 200: JSON': checkAnswer,
    'Phản hồi 200: ảnh và bảng': checkAnswer,
    'Phản hồi 200: không có căn cứ': checkAnswer,
    'Phản hồi 200: tối thiểu': (w, v) => check(w, v, { required: { status: 'string' } }),
    'Phản hồi 200: đầy đủ': (w, v) => check(w, v, { required: { status: 'string', model: 'string', index_docs: 'integer', capabilities: 'array', models: 'array' } }),
    'Phản hồi 200': (w, v) => check(w, v, { required: { params: 'array' } }),
    meta: (w, v) => check(w, v, { required: { file_id: 'string', name: 'string', mime: 'string', size: 'integer', sha256: 'string', request_id: 'string' } }),
    '202 Accepted: job mới': (w, v) => check(w, v, { required: { job_id: 'string', status: 'string' } }),
    'JSON: đang chạy': (w, v) => check(w, v, { required: { job_id: 'string', status: 'string' } }),
    'JSON: lỗi': (w, v) => check(w, v, { required: { job_id: 'string', status: 'string', error: 'string' } }),
  },
  'c1-chat-completions': {
    'Request: câu trắc nghiệm': (w, v) => check(w, v, CHAT_REQ),
    'Request: bóc tách trường từ ảnh': (w, v) => check(w, v, CHAT_REQ),
    'Phản hồi 200: JSON': (w, v) => {
      check(w, v, { required: { choices: 'array', usage: 'object' } });
      check(`${w} usage`, v.usage, { required: { prompt_tokens: 'integer', completion_tokens: 'integer' } });
    },
  },
  'c2-video': {
    'Lượt 1: video rồi câu 1': (w, v) => check(w, v, CHAT_REQ),
    'Lượt 2: lịch sử + câu 2 (chỉ chữ)': (w, v) => check(w, v, CHAT_REQ),
  },
};

for (const f of readdirSync(dir).filter((n) => n.endsWith('.mdx'))) {
  const page = f.replace('.mdx', '');
  const src = readFileSync(join(dir, f), 'utf8');
  for (const m of src.matchAll(/```(json|text)(?: title="([^"]*)")?\n([\s\S]*?)```/g)) {
    const [, lang, title = '(không tên)', body] = m;
    const where = `${page} [${title}]`;
    if (lang === 'json') {
      let v;
      try { v = JSON.parse(body); } catch (e) { errors.push(`${where}: JSON lỗi: ${e.message}`); continue; }
      checked++;
      rules[page]?.[title]?.(where, v);
    } else if (/^event:/m.test(body)) {
      // SSE: mọi dòng data: phải là JSON; kiểm done/citations của /api/generate.
      for (const ev of body.split(/\n\n+/)) {
        const name = ev.match(/^event: (.*)$/m)?.[1];
        const data = ev.match(/^data: (.*)$/m)?.[1];
        if (data === undefined) continue;
        let v;
        try { v = JSON.parse(data); } catch (e) { errors.push(`${where} event ${name}: data không phải JSON`); continue; }
        checked++;
        if (page === 'c3-vong-3' && title.startsWith('Phản hồi 200: SSE')) {
          if (name === 'done') checkAnswer(`${where} done`, v, { done: true });
          if (name === 'citations') checkCitations(`${where} citations`, v.citations);
          if (name === 'token') check(`${where} token`, v, { required: { delta: 'string' } });
          if (name === 'error') check(`${where} error`, v, { required: { error: 'string' } });
        }
      }
    }
  }
}

if (errors.length) {
  console.error(errors.map((e) => `FAIL ${e}`).join('\n'));
  process.exit(1);
}
console.log(`OK: ${checked} ví dụ parse được và đúng schema`);
