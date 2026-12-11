/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "pas-de-cycle",
      comment: "Deux modules qui s'importent mutuellement : l'ordre de chargement devient fragile.",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "pas-d-import-introuvable",
      comment: "Un import qui ne se résout vers rien casse au build ou à l'exécution.",
      severity: "error",
      from: {},
      to: { couldNotResolve: true, dependencyTypesNot: ["type-only"] },
    },
    {
      name: "prod-sans-dependance-de-dev",
      comment: "Le code servi ne doit pas dépendre d'un paquet de développement.",
      severity: "error",
      from: { path: "^(src|lib)/", pathNot: "\\.test\\.tsx?$" },
      to: { dependencyTypes: ["npm-dev"], dependencyTypesNot: ["type-only"] },
    },
    {
      name: "lib-n-importe-pas-l-interface",
      comment: "lib/ est la logique ; elle ne doit pas importer src/.",
      severity: "error",
      from: { path: "^lib/" },
      to: { path: "^src/" },
    },
    {
      name: "tests-hors-du-code-servi",
      comment: "Le code servi n'importe jamais un test.",
      severity: "error",
      from: { path: "^(src|lib)/" },
      to: { path: "^tests/" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: "^(dist|node_modules|coverage|reports|cloudrun)/" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
    },
  },
};
