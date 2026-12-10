// Sem requisição não há cookie nem cabeçalho: tudo vazio.
const vazio = { get: () => undefined, getAll: () => [], has: () => false, set() {}, delete() {} };
exports.cookies = async () => vazio;
exports.headers = async () => new Headers();
