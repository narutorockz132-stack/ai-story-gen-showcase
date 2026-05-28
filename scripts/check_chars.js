const fs = require('fs');
const path = 'c:/Users/LAPTOP/Documents/ai-story-gen/pages/editor.js';
const s = fs.readFileSync(path, 'utf8');
function count(ch) { return (s.match(new RegExp(ch.replace(/[-/\\^$*+?.()|[\]{}]/g,'\\$&'),'g'))||[]).length; }
console.log('backticks:', count('`'));
console.log("single quotes:", count("'"));
console.log('double quotes:', count('"'));
let tickIdx = [];
for (let i=0;i<s.length;i++){ if (s[i]==='`') tickIdx.push(i); }
if (tickIdx.length%2!==0) console.log('Unmatched backtick at index', tickIdx[tickIdx.length-1]);
else console.log('Backticks balanced');

// find occurrences of '//' inside JSX by checking for '//' between '>' and '<'
let lines = s.split('\n');
lines.forEach((ln, idx)=>{
  if (ln.includes('//') && ln.includes('<')){
    // crude: print lines that have '//' and '<' (likely JSX)
    console.log('Line', idx+1, ln.trim());
  }
});
