const body = {
  midBranch: true,
  textSoFar: '"Emilia watched the door and held her breath',
  quoteStateText: '"Emilia watched the door and held her breath',
  writingStyle: 'Default',
  tone: 'tense',
  title: 'Test',
  description: 'Test desc',
  location: 'Test room',
  background: '',
  characters: [{ name: 'Emilia', description: 'A cautious operative.' }],
};

const response = await fetch('http://localhost:3002/api/generate?debug=1', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

console.log('STATUS', response.status);
console.log(await response.text());
