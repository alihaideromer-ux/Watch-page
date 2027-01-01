'use strict';
var assert=require('assert');
var fs=require('fs');
var vm=require('vm');
var html=fs.readFileSync('Dawn-Watch-v03-artplayer.html','utf8');

function position(value){var index=html.indexOf(value);assert(index!==-1,'Missing watch-page integration marker: '+value);return index;}
assert(position('src/identity/anizip-resolver.js')<position('src/yozora-stream.js'),'AniZip resolver must load before the stream orchestrator.');
assert(position('src/core/hls-engine.js')<position('src/yozora-playback.js'),'HLS engine must load before the playback SDK.');
assert(position('src/yozora-playback.js')<position('src/yozora-tsukiro-adapter.js'),'The shared Tsukiro adapter must load after the playback SDK.');
assert(position('YozoraTsukiroPlayer')!==-1,'Watch page must use the shared Tsukiro player adapter.');
assert(position('getCanonicalIdentity(item)')!==-1,'Discovery candidates must expose canonical identity.');
assert(position('getProviderIdentity("Xanime",item)')!==-1,'Discovery candidates must expose provider projections.');
assert(position('getCanonicalIdentity()')!==-1,'Selected identity must be read from the active stream selection.');
assert(position('getProviderIdentity("MegaPlay")')!==-1,'Selected identity must be projected for provider resolution.');
assert(position('function catalogueWatchItem()')!==-1,'The consumer must adapt its selected catalogue record to the engine identity contract.');
assert(position('watchStream.select(catalogueItem)')!==-1,'Existing catalogue identity must be handed directly into the orchestrator when available.');
assert(position('watchStream.search(catalogueItem.title,{autoSelect:true})')!==-1,'Titles without IDs must enter engine discovery.');
assert(position('watchPlayback.load(sources')!==-1,'Normalized provider sources must enter the shared playback engine.');
assert(position('startTime:Number(detail.resumeAt)||0')!==-1,'Provider resume position must be passed through to the shared player.');
assert(position('watchPlayback.mount(box)')!==-1,'Shared player adapter must mount into the existing watch-page player container.');
assert(position('id="identity-matches"')!==-1,'Ambiguous identity results must be selectable in the watch page.');
assert(html.indexOf('if(art&&')===-1,'Episode progress must use the shared playback instance.');
assert(html.indexOf('devstreaming-cdn.apple.com')===-1,'The placeholder HLS test source must not remain in the watch page.');

var scripts=0;
var re=/<script\b([^>]*)>([\s\S]*?)<\/script>/gi,match;
while((match=re.exec(html))){
  if(/\bsrc\s*=/.test(match[1]))continue;
  if(/\btype\s*=\s*["']application\//i.test(match[1]))continue;
  var code=match[2].trim();
  if(!code)continue;
  scripts++;
  new vm.Script(code,{filename:'watch-page-inline-'+scripts+'.js'});
}
assert(scripts>=3,'Expected to syntax-check the watch page inline scripts.');
console.log('Watch Page integration checks passed; parsed '+scripts+' inline scripts.');
