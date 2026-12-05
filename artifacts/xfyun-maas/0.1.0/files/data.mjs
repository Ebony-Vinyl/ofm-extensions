export const settings = {
  id: 'xfyun-maas', prefix: 'XFYUN', name: 'iFlytek MaaS / Coding / Token', sourcePackage: 'opencode-xfyun-maas-auth', sourceVersion: '0.1.1', responseProtocol: 'xfyun-chat/1',
  authMethod: { id: 'api-key', label: 'Product-line API key', kind: 'api-key', resumable: false,
    inputSchema: { type: 'object', properties: { key: { type: 'string', minLength: 1 } }, required: ['key'], additionalProperties: false } },
  providers: [
    { id: 'xfyun-maas', name: '讯飞星辰 MaaS', origin: 'https://maas-api.cn-huabei-1.xf-yun.com', path: '/v2/chat/completions', models: [
      'spark-x2.6', 'spark-x2.6-4b', 'spark-x2.6-preview', 'spark-x2.5', 'spark-x2.5-4b', 'spark-x2.5-1.7b',
      'xopglm53', 'xopdeepseekv4pro0813', 'xopdeepseekv4flash0731', 'xopkimik27code', 'xopglm52', 'xopkimik26',
      'xopdeepseekv4pro', 'xopqwen36v35b', 'xopglm51', 'xop35qwen2b', 'xop3qwencodernext', 'xopqwen35397b',
      'xminimaxm25', 'xopglm5', 'xopkimik25', 'xopglmv47flash', 'xop3qwen80bnext', 'xop3qwen235b2507',
      'xop3qwen32b', 'xop3qwen14b', 'xop3qwen8b', 'xop3qwen4b', 'xop3qwen0b6', 'xdeepseekr1qwen32b', 'xqwen257bchat', 'xqwen14bchat',
    ] },
    { id: 'xfyun-coding', name: '讯飞 Coding Plan', origin: 'https://maas-coding-api.cn-huabei-1.xf-yun.com', path: '/v2/chat/completions', models: [
      'xsparkx2agent', 'xsparkx2', 'xsparkx2flash', 'auto', 'xopglm52', 'xopglm51', 'xopglm5', 'xopdeepseekv4pro',
      'xopdeepseekv4flash', 'xopdeepseekv32', 'xopkimi27code', 'xopkimik26', 'xopkimik25', 'xminimaxm25', 'xopqwen35397b',
      'xopqwen36v35b', 'xopqwen35v35b', 'xop3qwencodernext', 'xopglmv47flash',
    ] },
    { id: 'xfyun-token', name: '讯飞 Token Plan', origin: 'https://maas-token-api.cn-huabei-1.xf-yun.com', path: '/v2/chat/completions', models: [
      'spark-x2.5', 'xsparkx2flash', 'xopglm52', 'xopglm51', 'xopglm5', 'xopdeepseekv4pro', 'xopkimik26', 'xopkimik25',
      'xminimaxm25', 'xopqwen35397b', 'xopqwen36v35b', 'xopqwen35v35b', 'xop3qwencodernext', 'xopglmv47flash',
    ] },
  ],
}
