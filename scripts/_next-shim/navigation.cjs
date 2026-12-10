// redirect/notFound lançam, como no Next: quem os alcança num script está
// num caminho que, no app, interromperia a requisição.
exports.redirect = (url) => {
  throw Object.assign(new Error(`NEXT_REDIRECT ${url}`), { digest: "NEXT_REDIRECT" });
};
exports.notFound = () => {
  throw Object.assign(new Error("NEXT_NOT_FOUND"), { digest: "NEXT_NOT_FOUND" });
};
