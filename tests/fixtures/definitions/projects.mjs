// The definitions of done of the two projects that ran before a plan had one, mapped to the owner's own request.
// They are recorded in production with project_definition_amend; the tests here hold them to every rule.
import {readFileSync} from 'node:fs';
export const requests = JSON.parse(readFileSync(new URL('./requests.json', import.meta.url), 'utf8'));

const status = '#status', board = '#board', free = i => `#board button[data-cell='${i}']:empty`, cell = i => `#board button[data-cell='${i}']`;
/** Exactly this many of each mark on the board: an answer is one legal move, and no mark is lost or replaced. */
const marks = (x, o) => `^(?=(?:[^X]*X){${x}}[^X]*$)(?=(?:[^O]*O){${o}}[^O]*$)`;
const routed = {action: 'expectResponse', path: '/api/milestone-3-tic-tac-toe', within: 10,
  pattern: '"outcome":"success","move":[0-8],.*"provenance":\\{"turnId":"[0-9a-f-]{36}","provider":"[a-z0-9-]+","model":"[a-z0-9._:/-]+"'};
const vsAi = [{action: 'goto', path: '/milestone-3-tic-tac-toe'}, {action: 'click', selector: '#mode-vs-ai'}];
const game = (name, order) => ({name, signedIn: true, steps: [...vsAi,
  {action: 'repeat', max: 5, until: {selector: status, pattern: 'wins|draw'}, steps: [
    {action: 'clickAny', selectors: order.map(free)},
    {action: 'expectMatch', selector: status, pattern: "X's turn|wins|draw", within: 45}]},
  routed, {action: 'expectMatch', selector: status, pattern: 'O wins|draw', within: 5}]});

export const ticTacToe = {
  outcomes: [
    {statements: [1, 3, 5], criteria: ['A signed-in person plays complete games against the opponent; after each X exactly one O appears on a cell that was free, until a result is shown.',
      'The server records with each move the request, the provider and the model that chose it.', 'The board and its legal moves go to the opponent, its answer is validated, retries are bounded and a final failure is visible.'],
      verify: [{live: 'One answer is one legal routed move'}, {live: 'A full game from the first cell on'}, {record: 'full_ci'}, {record: 'independent_review'}]},
    {statements: [4], criteria: ['No fixed model, search, simulated answer or scripted fallback chooses a move; without an answer the board stays as it is.'], verify: [{record: 'independent_review'}, {live: 'A signed-out visitor starts no paid move'}]},
    {statements: [8], criteria: ['In production the opponent loses none of four full games that attack from different sides.', 'The answers of the server name the provider and the model of its moves.'],
      verify: [{live: 'A full game from the first cell on'}, {live: 'A full game from the last cell back'}, {live: 'A full game from the centre'}, {live: 'A full game over the corners'}]},
    {statements: [5, 10], criteria: ['Two people still play on one screen: turns alternate, a taken cell keeps its mark, a win ends the game, New Game clears the board.', 'A new game started while the opponent is choosing is not changed by the late answer.'],
      verify: [{live: 'Two people play to a win and start again'}, {live: 'A new game is not disturbed by a late answer'}, {contract: 'Initial signed-out page baseline is preserved'}, {contract: 'Two-player mode still alternates and blocks overwrite'}]},
    {statements: [6, 7], criteria: ['A signed-out visitor is told that signing in is required and no O is played; paid inference runs only for the authenticated owner and is metered.'],
      verify: [{live: 'A signed-out visitor starts no paid move'}, {record: 'full_ci'}]},
    {statements: [2, 9, 11, 13], criteria: ['The verified change is live in production after the full checks, an independent review and the governed release.'],
      verify: [{record: 'release'}, {record: 'full_ci'}, {record: 'independent_review'}]}],
  context: [12],
  live: [
    {name: 'One answer is one legal routed move', signedIn: true, steps: [...vsAi, {action: 'click', selector: cell(4)},
      {action: 'expectMatch', selector: status, pattern: "X's turn", within: 45}, routed, {action: 'expectMatch', selector: board, pattern: marks(1, 1)}, {action: 'expectText', selector: cell(4), value: 'X'},
      {action: 'clickAny', selectors: [0, 1, 2, 3, 5, 6, 7, 8].map(free)}, {action: 'expectMatch', selector: board, pattern: marks(2, 2), within: 45}]},
    game('A full game from the first cell on', [0, 1, 2, 3, 4, 5, 6, 7, 8]),
    game('A full game from the last cell back', [8, 7, 6, 5, 4, 3, 2, 1, 0]),
    game('A full game from the centre', [4, 0, 8, 2, 6, 1, 7, 3, 5]),
    game('A full game over the corners', [0, 8, 2, 6, 4, 1, 5, 3, 7]),
    {name: 'Two people play to a win and start again', signedIn: true, steps: [{action: 'goto', path: '/milestone-3-tic-tac-toe'}, {action: 'click', selector: '#mode-two-player'},
      {action: 'click', selector: cell(0)}, {action: 'expectText', selector: status, value: "O's turn"}, {action: 'click', selector: cell(4)}, {action: 'click', selector: cell(0)},
      {action: 'expectMatch', selector: board, pattern: marks(1, 1)}, {action: 'click', selector: cell(1)}, {action: 'click', selector: cell(5)}, {action: 'click', selector: cell(2)},
      {action: 'expectText', selector: status, value: 'X wins'}, {action: 'click', selector: cell(8)}, {action: 'expectMatch', selector: board, pattern: marks(3, 2)},
      {action: 'click', selector: '#new-game'}, {action: 'expectText', selector: status, value: "X's turn"}, {action: 'expectText', selector: board, value: ''}]},
    {name: 'A new game is not disturbed by a late answer', signedIn: true, steps: [...vsAi, {action: 'click', selector: cell(4)}, {action: 'click', selector: '#new-game'},
      {action: 'expectText', selector: board, value: ''}, {action: 'click', selector: cell(0)}, {action: 'expectMatch', selector: status, pattern: "X's turn", within: 45},
      {action: 'expectMatch', selector: board, pattern: marks(1, 1)}, {action: 'expectText', selector: cell(0), value: 'X'}]},
    {name: 'A signed-out visitor starts no paid move', signedIn: false, steps: [...vsAi, {action: 'click', selector: cell(4)},
      {action: 'expectMatch', selector: "[data-testid='ttt-ai-auth-required']", pattern: 'required|session|sign', within: 40}, {action: 'expectMatch', selector: board, pattern: marks(1, 0)}]}],
};

const input = "textarea[aria-label='Message']", send = "button[aria-label='Send']", log = "section[aria-label='Conversation messages']";
const overview = '/api/projects/overview', mine = '"request":"[^"]*{{run}}';
const say = (request, within) => [{action: 'goto', path: '/developer'}, {action: 'fill', selector: "textarea[aria-label='What should be built?']", value: request},
  {action: 'click', selector: "button:has-text('Open project chat')", within: 30}, {action: 'expectVisible', selector: input, within: 40}, {action: 'click', selector: send, within}];
const answered = {action: 'expectVisible', selector: "button[aria-label='Reply to assistant message']", within: 90};
/** The request starts one durable project with these words and its first stage, and the check stops it again. */
const starts = (name, request) => ({name, signedIn: true, steps: [...say(request, 40), answered,
  {action: 'expectApi', path: overview, pattern: mine, count: 1, within: 30},
  {action: 'expectApi', path: overview, pattern: mine + '(?:[^"\\\\]|\\\\.)*","status":"(?:running|waiting)","phase":"research"', count: 1, within: 20},
  {action: 'expectMatch', selector: log, pattern: 'persistent project in Developer Orchestrator'}],
cleanup: [{action: 'fill', selector: input, value: 'Stop this project.', within: 25}, {action: 'click', selector: send, within: 25},
  {action: 'expectApi', path: overview, pattern: mine + '(?:[^"\\\\]|\\\\.)*","status":"(?:running|waiting|awaiting_input|awaiting_approval|paused|blocked)"', count: 0, within: 40}]});
/** The message gets an answer of its own and starts no project. */
const startsNothing = (name, request, answer) => ({name, signedIn: true, steps: [...say(request, 40), answered,
  {action: 'expectMatch', selector: log, pattern: answer, within: 20}, {action: 'expectApi', path: overview, pattern: mine, count: 0, within: 5}],
cleanup: [{action: 'expectApi', path: overview, pattern: mine, count: 0, within: 5}]});

export const intake = {
  outcomes: [
    {statements: [1, 3, 7, 8, 12, 13], criteria: ['Requests for software in ordinary words, without a command or a known keyword, each start exactly one durable project that keeps the words of the request and begins with research.'],
      verify: [{live: 'A wish in plain words starts one project'}, {live: 'A need told as a problem starts one project'}, {record: 'independent_review'}]},
    {statements: [4, 5], criteria: ['A request that begins with "Commission a new Developer Orchestrator project" starts the durable project.'], verify: [{live: 'The reported wording starts one project'}]},
    {statements: [9, 16], criteria: ['A question, a quoted instruction and a request that says not to build get an answer and start no project.'],
      verify: [{live: 'A request to explain starts nothing'}, {live: 'A quoted instruction starts nothing'}, {live: 'A request not to build starts nothing'}]},
    {statements: [10], criteria: ['An unclear wish is answered with a question or a conversation and starts no project.'], verify: [{live: 'An unclear wish starts nothing'}]},
    {statements: [11, 14, 15], criteria: ['One request starts one project in the named repository under the owner\'s authority; the reply says that a project was saved only when its record exists.'],
      verify: [{live: 'A wish in plain words starts one project'}, {live: 'A request to explain starts nothing'}, {record: 'full_ci'}, {record: 'independent_review'}]},
    {statements: [17], criteria: ['Regression tests cover the named phrasings, negative and ambiguous examples, duplicate prevention and the separation of owner and guest.'], verify: [{record: 'full_ci'}, {record: 'independent_review'}]},
    {statements: [2, 18, 20, 21, 22], criteria: ['The verified change is live in production after the full checks, an independent review and the governed release, and production intake is proven there.'],
      verify: [{record: 'release'}, {record: 'full_ci'}, {record: 'independent_review'}, {live: 'A wish in plain words starts one project'}, {contract: 'Signed-out root renders stable intake marker'}]}],
  context: [6, 19],
  live: [
    starts('A wish in plain words starts one project', 'Check {{run}}: it would be lovely if our team had a small page in mfackrell/katie where everybody ticks off which day they watered the office plants, and the ticks were still there after a reload.'),
    starts('A need told as a problem starts one project', 'Check {{run}}: we keep double booking the meeting room. Could you put together a little web page in mfackrell/katie that shows who has it and refuses a second booking?'),
    starts('The reported wording starts one project', 'Check {{run}}: Commission a NEW Developer Orchestrator project in mfackrell/katie that adds a page with a countdown to a date the visitor picks.'),
    startsNothing('A request to explain starts nothing', 'Check {{run}}: please explain how one would build a web app for booking a meeting room. I only want to understand it.', 'book|room|database|calendar'),
    startsNothing('A quoted instruction starts nothing', 'Check {{run}}: my colleague wrote "build a web app that tracks our plants" in an email. What do you think they mean by tracks?', 'track|plant|colleague'),
    startsNothing('A request not to build starts nothing', 'Check {{run}}: do not build anything yet. I am only comparing whether a dashboard or a weekly email would serve our team better.', 'dashboard|email'),
    startsNothing('An unclear wish starts nothing', 'Check {{run}}: I have been thinking we might do something with an app some day.', 'app|what|which|tell')],
};
export const contracts = {ticTacToe: ['Initial signed-out page baseline is preserved', 'Two-player mode still alternates and blocks overwrite',
  'Signed-out vs-ai turn shows auth-required AI failure and keeps board legal', 'New game reset remains correct after failed AI turn', 'Reload baseline remains reset to fresh state'],
intake: ['Signed-out root renders stable intake marker']};
