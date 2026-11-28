// One real request to the configured endpoint, with the key never printed.
//
//   LLM_BASE_URL=... LLM_MODEL=... LLM_API_KEY=... node scripts/probe-model.mts "вопрос"
import { configFromEnv, describeModel, openAiCompatible } from "../packages/models/src/index.ts";

const config = configFromEnv(process.env);
const where = describeModel(config);
const model = openAiCompatible(config);
const question = process.argv[2] ?? "Ответь одним предложением: что такое энтропия?";

console.log(`адрес:  ${where.endpoint}`);
console.log(`модель: ${where.model}`);
console.log(`ключ:   ${where.keyPresent ? "задан (не показывается)" : "не нужен"}`);

const started = performance.now();
try {
  const reply = await model.chat({
    messages: [{ role: "user", content: question }],
    maxTokens: 120,
    temperature: 0,
  });
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  console.log(`ответ (${seconds} с): ${reply.text.trim()}`);
  console.log(`токены: ${reply.usage ? `${reply.usage.input} вход, ${reply.usage.output} выход, ${reply.usage.cacheRead} в кэше` : "эндпоинт их не сообщил"}`);
  console.log(`остановка: ${reply.stop ?? "нет"}`);
} catch (error) {
  console.error(`не вышло: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
