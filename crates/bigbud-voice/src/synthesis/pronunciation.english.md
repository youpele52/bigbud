# English pronunciation fallbacks

The English neural voices use these entries when the installed vocabulary and word-ending rules cannot resolve a word. Use lowercase keys and familiar words that sound like the missing term.

Add one `term = spoken words` per line inside a `pronunciation` block. Keep each term unique. For a word without a good sound-alike, `/…/` supplies the exact phonemes instead. Use only sounds supported by the target pack; otherwise the word is spelled out.

## Sound-alikes

```pronunciation
or = ore
codex = co decks
```

## Reported English omissions

[The upstream missing-word report](https://github.com/k2-fsa/sherpa-onnx/issues/4247) covers several different dictionaries. Keep the pack’s own reading when present. Regular endings such as “paired”, “chaired” and “merging” use the existing stem rules.

```pronunciation
her = /hɜɹ/
per = /pɜɹ/
seem = seam
technician = /tɛknˈɪʃən/
downloadable = download able
scripting = script ing
untitled = un titled
remix = re mix
offence = offense
programme = program
organisation = organization
smartphone = smart phone
standalone = stand alone
kuwait = /kuwˈeɪt/
malaysia = /məlˈeɪʒə/
tsunami = /tsunˈɑmi/
ecclesiastes = /ɪkliziˈæstiz/
```

## Software terminology

```pronunciation
localhost = local host
frontend = front end
backend = back end
workflow = work flow
codebase = code base
webhook = web hook
runtime = run time
breakpoint = break point
callback = call back
changelog = change log
chatbot = chat bot
commandline = command line
config = con fig
datasource = data source
datastore = data store
filepath = file path
filetype = file type
filesystem = file system
firmware = firm wear
hostname = host name
lifecycle = life cycle
namespace = name space
plugin = plug in
plugins = plug inns
realtime = real time
stylesheet = style sheet
subfolder = sub folder
uploader = up loader
webapp = web app
webpage = web page
websocket = web socket
workaround = work around
workspace = work space
worktree = work tree
```

## Development and collaboration

```pronunciation
bitcoin = bit coin
blockchain = block chain
breadcrumb = bread crumb
chatroom = chat room
chromecast = chrome cast
dataset = data set
datasets = data sets
dropbox = drop box
gameboy = game boy
headshot = head shot
hotmail = hot mail
icloud = I cloud
inbox = in box
jailbreak = jail break
kickstarter = kick starter
landline = land line
leaderboard = leader board
macbook = mac book
meetup = meet up
motherboard = mother board
overclock = over clock
playlist = play list
preordered = pre ordered
readmission = re admission
resend = re send
respawn = re spawn
rockstar = rock star
salesforce = sales force
speakerphone = speaker phone
uninstall = un install
upvote = up vote
walkthrough = walk through
webinar = /wˈɛbɪnɑɹ/
wishlist = wish list
wordpress = word press
xbox = X box
```

## General vocabulary

```pronunciation
multilingual = multi lingual
readback = read back
username = user name
screenshot = screen shot
filename = file name
```

## Interface and everyday compounds

```pronunciation
autocomplete = auto complete
autofill = auto fill
checkbox = check box
darkmode = dark mode
dropdown = drop down
fullscreen = full screen
hotkey = hot key
inline = in line
livestream = live stream
logout = log out
lowercase = lower case
metadata = meta data
multiline = /mˈʌlti lˌaɪn/
newsfeed = news feed
placeholder = place holder
popup = pop up
roadmap = road map
screenshots = screen shots
scrollbar = scroll bar
searchbox = search box
signup = sign up
smartwatch = smart watch
timezone = time zone
tooltip = tool tip
touchscreen = touch screen
uppercase = upper case
viewport = view port
whitespace = white space
wildcard = wild card
wordcount = word count
```

## British spellings

```pronunciation
analyse = analyze
analyser = analyzer
authorise = authorize
categorise = categorize
customise = customize
emphasise = emphasize
finalise = finalize
generalise = generalize
initialise = initialize
instalment = installment
localise = localize
maximise = maximize
minimise = minimize
normalise = normalize
optimise = optimize
optimisation = optimization
organise = organize
prioritise = prioritize
serialise = serialize
specialise = specialize
stabilise = stabilize
standardise = standardize
summarise = summarize
synchronise = synchronize
synchronisation = synchronization
visualise = visualize
```

## Frequent names and abbreviations

Checked against the [Google English frequency list](https://github.com/first20hours/google-10000-english). These are last-resort readings, not context-aware expansions.

```pronunciation
microsoft = micro soft
de = /də/
non = /nɑn/
ii = two
ca = C A
et = /ɛt/
st = S T
paul = pawl
sony = so knee
jan = january
feb = february
apr = april
jul = july
aug = august
sep = september
oct = october
nov = november
dec = december
```
