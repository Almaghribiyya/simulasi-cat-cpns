export function pointsFor(question, answer, rule) {
  if (!answer) return rule.blankPoints;
  if (rule.subtests[question.subtest].scoring === "weighted") {
    return question.weights[answer] ?? rule.blankPoints;
  }
  return answer === question.correctId ? rule.correctPoints : rule.blankPoints;
}

export function score(questions, answers, rule) {
  const subtests = Object.fromEntries(Object.entries(rule.subtests).map(([id, spec]) =>
    [id, { points: 0, max: spec.max, threshold: spec.threshold }]));
  for (const question of questions) {
    subtests[question.subtest].points += pointsFor(question, answers[question.id], rule);
  }
  const scores = Object.values(subtests);
  for (const result of scores) {
    result.margin = result.points - result.threshold;
    result.met = result.margin >= 0;
  }
  return {
    subtests,
    total: scores.reduce((sum, result) => sum + result.points, 0),
    max: rule.maxScore,
    met: scores.every((result) => result.met),
  };
}
