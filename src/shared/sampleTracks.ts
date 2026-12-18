import type { SampleTrack } from './types.ts';

export const SAMPLE_TRACKS: SampleTrack[] = [
  {
    id: 'sample-mandarin-taipei',
    title: 'Moonlight Over Taipei',
    nativeTitle: '台北夜雨月光',
    artist: 'Lin Chen-Yu (林晨宇)',
    language: 'Mandarin Chinese',
    pronunciationSystem: 'Tone-marked Pinyin',
    durationSec: 46,
    bpm: 78,
    backdropUrl: '/src/assets/images/mv_mandarin_taipei_1797595295941.jpg',
    youtubeStyleTitle: 'Lin Chen-Yu 林晨宇 - 台北夜雨月光 (Moonlight Over Taipei) [Official MV] 4K',
    chords: [
      [53, 57, 60, 64], // Fmaj7
      [52, 55, 59, 62], // Em7
      [50, 53, 57, 60], // Dm7
      [48, 52, 55, 59], // Cmaj7
    ],
    lrcText: `[00:01.50] 细雨落在台北的石板街
[00:06.20] 暖黄的灯笼倒映在水面
[00:11.00] 你撑着伞慢慢走进夜色里
[00:16.00] 像一首还没写完的旧诗篇
[00:21.20] 风轻轻吹散了茶香和思念
[00:26.40] 远处的钟声回荡在屋檐
[00:31.50] 如果今晚的月光不肯告别
[00:36.80] 就让我们在雨声里再多留一夜`,
  },
  {
    id: 'sample-japanese-tokyo',
    title: 'Last Train to Shimokitazawa',
    nativeTitle: '下北沢の終電',
    artist: 'Haruka Sato (佐藤遥)',
    language: 'Japanese',
    pronunciationSystem: 'Hepburn Romaji',
    durationSec: 46,
    bpm: 84,
    backdropUrl: '/src/assets/images/mv_japanese_tokyo_1797595296333.jpg',
    youtubeStyleTitle: 'Haruka Sato 佐藤遥 - 下北沢の終電 (Last Train to Shimokitazawa) [Official Music Video]',
    chords: [
      [50, 57, 61, 64], // Dmaj9
      [47, 54, 57, 62], // Bm7
      [43, 50, 54, 59], // Gmaj7
      [45, 52, 55, 61], // A7
    ],
    lrcText: `[00:01.50] 夕暮れの窓に映る東京の灯り
[00:06.40] 揺れる電車の音が胸に響く
[00:11.40] イヤホン越しに聴こえた懐かしいメロディ
[00:16.50] まだ言えなかった言葉を思い出す
[00:21.80] 下北沢のホームに降り立つ頃
[00:26.80] 夜風がそっと背中を押してくれる
[00:32.00] 遠回りしてもきっと大丈夫だから
[00:37.20] 明日もまたこの街で歌い続けよう`,
  },
  {
    id: 'sample-korean-seoul',
    title: 'Amber Dusk in Seongsu',
    nativeTitle: '성수의 노을',
    artist: 'Minji Seo (서민지)',
    language: 'Korean',
    pronunciationSystem: 'Revised Romanization',
    durationSec: 46,
    bpm: 76,
    backdropUrl: '/src/assets/images/mv_korean_seoul_1797595296505.jpg',
    youtubeStyleTitle: 'Minji Seo (서민지) - 성수의 노을 (Amber Dusk in Seongsu) [Acoustic Live MV]',
    chords: [
      [48, 55, 59, 64], // Cmaj7
      [45, 52, 55, 60], // Am7
      [41, 48, 52, 57], // Fmaj7
      [43, 50, 53, 59], // G7
    ],
    lrcText: `[00:01.50] 붉게 물든 성수의 옥상 위로
[00:06.20] 따뜻한 조명이 하나둘 켜질 때
[00:11.20] 기타 줄을 타고 흐르는 작은 숨결
[00:16.40] 오늘 하루의 피로가 천천히 녹아내려
[00:21.60] 저 멀리 남산의 불빛이 반짝이면
[00:26.80] 우리는 말없이 서로를 바라보았지
[00:32.00] 이 밤이 지나가도 잊지 않을게
[00:37.00] 노을빛 아래 함께 부른 우리의 노래`,
  },
];
