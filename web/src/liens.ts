export const URL_GITHUB = 'https://github.com/NeousAxis/regenvox'
export const URL_REGENERE = 'https://regenereplus.ch'
export const EMAIL_CONTACT = 'hello@regenereplus.ch'
export const URL_CLE_ANTHROPIC = 'https://console.anthropic.com/'
export const URL_CLE_MISTRAL = 'https://console.mistral.ai/'
export const URL_CLE_OPENAI = 'https://platform.openai.com/api-keys'

// Autres services compatibles OpenAI : chacun accepte les appels directs depuis le navigateur (vérifié le 27.10.2026).
// GLM (Zhipu) refuse ces appels : il est accessible par OpenRouter.
export const SERVICES_AUTRES = [
  { code: 'deepseek', nom: 'DeepSeek', adresse: 'https://api.deepseek.com/v1', cles: 'https://platform.deepseek.com/api_keys' },
  { code: 'qwen', nom: 'Qwen (Alibaba Cloud)', adresse: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', cles: 'https://www.alibabacloud.com/en/product/modelstudio' },
  { code: 'meta', nom: 'Meta (Llama API)', adresse: 'https://api.llama.com/compat/v1', cles: 'https://llama.developer.meta.com/' },
  { code: 'openrouter', nom: 'OpenRouter', adresse: 'https://openrouter.ai/api/v1', cles: 'https://openrouter.ai/keys' },
] as const

// Kimi (Moonshot AI) n'est plus proposé (décision du 02.12.2026) : une simulation complète y a duré plus d'une heure
// (modèles qui réfléchissent longuement, comptes limités à un appel à la fois et à quelques appels par minute).
// Refusé aussi par une adresse saisie à la main, et ses modèles sont retirés des listes (OpenRouter).
export const NON_PROPOSES = /moonshot|kimi/i
