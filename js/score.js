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

export function reviewData(questions, answers, marks, rule) {
  const subtests = Object.fromEntries(Object.entries(rule.subtests).map(([id, spec]) => [id, {
    blank: 0, correct: 0, incorrect: 0, weighted: spec.scoring === "weighted",
    weights: [0, 0, 0, 0, 0], topics: new Map(),
  }]));
  const rows = questions.map((question, index) => {
    const answer = answers[question.id];
    const points = pointsFor(question, answer, rule);
    const spec = rule.subtests[question.subtest];
    const summary = subtests[question.subtest];
    if (!answer) summary.blank += 1;
    else if (summary.weighted) summary.weights[points - 1] += 1;
    else if (answer === question.correctId) summary.correct += 1;
    else summary.incorrect += 1;

    if (!summary.topics.has(question.topic)) {
      summary.topics.set(question.topic, { answered: 0, count: 0, points: 0, max: 0 });
    }
    const topic = summary.topics.get(question.topic);
    topic.answered += Number(Boolean(answer));
    topic.count += 1;
    topic.points += points;
    topic.max += spec.max / spec.count;
    return { question, number: index + 1, answer, points, weighted: summary.weighted, marked: Boolean(marks[question.id]) };
  });
  return { rows, subtests };
}

export function matchesReview(row, filter) {
  if ((filter.subtest && row.question.subtest !== filter.subtest) ||
      (filter.topic && row.question.topic !== filter.topic) ||
      (filter.marked && !row.marked)) return false;
  switch (filter.answer) {
    case "blank": return !row.answer;
    case "incorrect": return Boolean(row.answer && !row.weighted && row.answer !== row.question.correctId);
    case "weighted": return Boolean(row.answer && row.weighted && row.points >= 1 && row.points <= 4);
    default: return true;
  }
}
