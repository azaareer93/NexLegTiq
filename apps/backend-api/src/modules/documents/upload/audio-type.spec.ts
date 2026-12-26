import { sniffAudioType } from './audio-type';

const EBML = '\x1a\x45\xdf\xa3';
const bin = (text: string) => Buffer.from(text, 'latin1');

describe('sniffAudioType (D-291)', () => {
  it.each([
    [`${EBML}....webm....A_OPUS`, 'note.webm', 'audio/webm'],
    ['OggS......OpusHead', 'note.OGG', 'audio/ogg'],
    ['OggS......\x01vorbis', 'note.ogg', 'audio/ogg'],
    ['\0\0\0\x1cftypiso5....hdlr\0\0\0\0\0\0\0\0soun', 'note.m4a', 'audio/mp4'],
    // A title that says "video" is not a video track.
    ['\0\0\0\x1cftypM4A ....my video notes', 'note.m4a', 'audio/mp4'],
    ['ID3\x04........', 'note.mp3', 'audio/mpeg'],
    ['\xff\xfb\x90\x00....', 'note.mp3', 'audio/mpeg'],
    ['RIFF\0\0\0\0WAVEfmt ', 'ملاحظة.wav', 'audio/wav'],
  ])('should accept %#', (head, filename, mimeType) => {
    expect(sniffAudioType(bin(head), filename)).toEqual({
      ext: filename.toLowerCase().split('.').pop(),
      mimeType,
    });
  });

  it.each([
    ['a name of another kind', 'ID3\x04........', 'note.wav'],
    ['a document called audio', '%PDF-1.7 ....', 'note.mp3'],
    ['a program called audio', 'MZ\x90\x00....', 'note.mp3'],
    ['an empty file', '', 'note.mp3'],
    ['UTF-16 text', '\xff\xfeh\0i\0', 'note.mp3'],
    ['AAC frames called mp3', '\xff\xf1\x50\x80....', 'note.mp3'],
    ['a webm video', `${EBML}....webm..V_VP9..A_OPUS`, 'note.webm'],
    ['a Matroska file', `${EBML}....matroska..A_OPUS`, 'note.webm'],
    ['a webm without an audio track', `${EBML}....webm....`, 'note.webm'],
    ['an Ogg video', 'OggS..\x80theora..\x01vorbis', 'note.ogg'],
    ['an Ogg of another kind', 'OggS......Skeleton', 'note.ogg'],
    ['an MP4 video', '\0\0\0\x1cftypisom....hdlr\0\0\0\0\0\0\0\0vide', 'note.m4a'],
    ['a HEIC image', '\0\0\0\x1cftypheic....', 'note.m4a'],
    ['an AVI', 'RIFF\0\0\0\0AVI LIST', 'note.wav'],
  ])('should refuse %s', (_what, head, filename) => {
    expect(sniffAudioType(bin(head), filename)).toBeNull();
  });
});
