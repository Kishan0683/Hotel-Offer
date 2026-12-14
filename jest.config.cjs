const project = (name) => ({
  displayName: name,
  roots: ["<rootDir>/src", "<rootDir>/tests"],
  testMatch: ["<rootDir>/tests/" + name + "/**/*.test.ts"],
  transform: { "^.+\\.ts$": ["ts-jest", { tsconfig: "tsconfig.json" }] },
  testEnvironment: "node",
});

module.exports = {
  projects: ["unit", "workflow", "integration"].map(project),
  collectCoverageFrom: ["src/services/aggregate.ts", "src/validators/query.ts"],
  coverageThreshold: {
    global: { statements: 80, branches: 80, functions: 80, lines: 80 },
  },
};
