export function reliabilityCliAction(argv: readonly string[]): "run" | "packet" | "record" {
  const packet = argv.includes("--packet");
  const record = argv.includes("--record");
  if (packet && record) {
    throw new Error("Choose either --packet or --record.");
  }
  if (packet) return "packet";
  if (record) return "record";
  return "run";
}

export function reliabilityScoresPath(argv: readonly string[]): string {
  const index = argv.indexOf("--scores");
  const value = index >= 0 ? argv[index + 1] : undefined;
  if (!value || value.startsWith("--")) {
    throw new Error("Pass --scores with the blind packet file.");
  }
  return value;
}

export function reliabilityEvalId(argv: readonly string[]): string | undefined {
  const index = argv.indexOf("--eval");
  const value = index >= 0 ? argv[index + 1] : undefined;
  if (index >= 0 && (!value || value.startsWith("--"))) {
    throw new Error("Pass --eval with a reliability suite id.");
  }
  return value;
}

export function reliabilityCliMode(argv: readonly string[]): "mock" | "live" | "ollama" {
  const index = argv.indexOf("--mode");
  const value = index >= 0 ? argv[index + 1] : undefined;
  if (value === "live" || value === "ollama" || value === "mock") return value;
  return "mock";
}
