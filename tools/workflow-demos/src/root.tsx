import {AbsoluteFill, Composition, Folder, useCurrentFrame} from 'remotion';
import {Icon} from './graphics';
import {Architecture, ARCHITECTURE_DURATION, ARCHITECTURE_HEIGHT, ARCHITECTURE_WIDTH} from './architecture';
import {Batch, Share} from './handoff';
import {BEATS, CROSSFADE, DURATION, FPS, HEIGHT, LOOP_FADE, WIDTH, ease, linear, move, type BeatFrame} from './motion';
import {Browser, Offline} from './offline';
import {localize, stories, type Clip, type Language, type Scene, type Variant} from './story';
import './stage.css';
import './architecture.css';

const scenes = {offline: Offline, browser: Browser, batch: Batch};
const languages: Language[] = ['zh', 'en'];
const variants: Variant[] = ['traditional', 'boost'];
const opening: BeatFrame = {beat: 0, frame: 0};
const loopStart = DURATION - 1 - LOOP_FADE;

function SceneArt(props: Clip) {
  const frame = useCurrentFrame();
  const {scene, language, variant} = props;
  const story = stories[scene];
  const beat = frame >= BEATS[2] ? 2 : frame >= BEATS[1] ? 1 : 0;
  const frameInBeat = frame - BEATS[beat];
  const restart = ease(frame - loopStart, LOOP_FADE);
  const looping = restart > 0;
  const current: BeatFrame = looping ? opening : {beat, frame: frameInBeat};
  const previous: BeatFrame | undefined = looping
    ? {beat: 2, frame: loopStart - BEATS[2]}
    : beat > 0 && frameInBeat < CROSSFADE
      ? {beat: beat === 2 ? 1 : 0, frame: BEATS[beat] - BEATS[beat - 1] - 1}
      : undefined;
  const mix = looping ? restart : previous ? ease(frameInBeat + 1, CROSSFADE) : 1;
  const transitioning = Boolean(previous && mix < 1);
  const enter = looping ? restart : previous ? move(frameInBeat + 1, 3, CROSSFADE) : 1;
  const outOpacity = 1 - linear(mix, 0, looping ? .48 : .52);
  const inOpacity = looping ? linear(restart, .4, 1) : linear(enter, 0, .82);
  const captionOut = 1 - linear(mix, 0, .4);
  const captionIn = linear(mix, .42, .92);
  const stageStep = looping
    ? 2 * (1 - restart)
    : beat === 0
      ? 0
      : (beat - 1) + mix;
  const progress = BEATS.map((start, i) => {
    const end = BEATS[i + 1] ?? loopStart;
    return linear(frame, start, end - 1) * (1 - restart);
  });
  const currentCaption = story[variant][current.beat];
  const previousCaption = previous ? story[variant][previous.beat] : undefined;
  const ringProgress = transitioning && previous
    ? progress[previous.beat] * captionOut + progress[current.beat] * captionIn
    : progress[current.beat];
  const Shot = scene === 'share' ? null : scenes[scene];

  return <AbsoluteFill className={`clip ${variant}`} lang={language === 'zh' ? 'zh-CN' : 'en'}>
    <header className="masthead">
      <div className="brand"><span><Icon name={variant === 'boost' ? 'bolt' : 'layers'} size={21}/></span>
        {variant === 'boost' ? 'DockerBoost' : localize(language, ['传统流程', 'Traditional workflow'])}
      </div>
      <div className="case"><b>{story.number}</b><span>{localize(language, story.name)}</span></div>
    </header>
    <div className={`stage ${scene}`}>
      <div className="stage-orbit orbit-left" style={{transform: `translate3d(${-26 * stageStep}px, ${-8 * stageStep}px, 0)`}}/>
      <div className="stage-orbit orbit-right" style={{transform: `translate3d(${-38 * stageStep}px, ${10 * stageStep}px, 0)`}}/>
      {Shot ? <>
        {transitioning && previous && outOpacity > 0 && <div className="shot" style={{
          opacity: outOpacity,
          transform: looping
            ? `scale(${1 - .025 * mix})`
            : `translate3d(${-110 * mix}px, 0, 0) scale(${1 - .03 * mix})`,
        }}>
          <Shot {...props} {...previous}/>
        </div>}
        <div className="shot" style={transitioning ? {
          opacity: inOpacity,
          transform: looping
            ? `scale(${.98 + .02 * enter})`
            : `translate3d(${110 * (1 - enter)}px, 0, 0) scale(${.975 + .025 * enter})`,
        } : undefined}>
          <Shot {...props} {...current}/>
        </div>
      </> : <div className="shot">
        <Share {...props} current={current} previous={previous} mix={mix} looping={looping}/>
      </div>}
    </div>
    <footer className="caption">
      <div className="caption-title">
        <div className="beat-index">
          <svg viewBox="0 0 44 44">
            <circle cx="22" cy="22" r="20" pathLength="1" strokeDasharray={`${ringProgress} 1`}/>
          </svg>
          {transitioning && previous && captionOut > 0 && <span className="beat-num" style={{opacity: captionOut}}>0{previous.beat + 1}</span>}
          <span className="beat-num" style={transitioning ? {opacity: captionIn} : undefined}>0{current.beat + 1}</span>
        </div>
        <div className="caption-copy">
          {transitioning && previousCaption && captionOut > 0 && <div style={{
            opacity: captionOut,
            transform: looping ? undefined : `translate3d(${-14 * mix}px, 0, 0)`,
          }}>
            <h1>{localize(language, previousCaption[0])}</h1>
            <p>{localize(language, previousCaption[1])}</p>
          </div>}
          <div style={transitioning ? {
            opacity: captionIn,
            transform: looping ? undefined : `translate3d(${14 * (1 - captionIn)}px, 0, 0)`,
          } : undefined}>
            <h1>{localize(language, currentCaption[0])}</h1>
            <p>{localize(language, currentCaption[1])}</p>
          </div>
        </div>
      </div>
      <div className="timeline">{progress.map((value, i) =>
        <div key={i}><i style={{width: `${value * 100}%`}}/></div>
      )}</div>
    </footer>
  </AbsoluteFill>;
}

export const Root = () => <><Folder name="architecture">{languages.map(language =>
  <Composition key={language} id={`architecture-boost-${language}`} component={Architecture}
    defaultProps={{language}} durationInFrames={ARCHITECTURE_DURATION} fps={FPS} width={ARCHITECTURE_WIDTH} height={ARCHITECTURE_HEIGHT}/>
)}</Folder>{(Object.keys(stories) as Scene[]).map(scene =>
  <Folder key={scene} name={scene}>
    {variants.flatMap(variant => languages.map(language => {
      const id = `${scene}-${variant}-${language}`;
      return <Composition key={id} id={id} component={SceneArt}
        defaultProps={{scene, variant, language}} durationInFrames={DURATION} fps={FPS} width={WIDTH} height={HEIGHT}/>;
    }))}
  </Folder>)}</>;
