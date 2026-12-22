import type { Rng } from '../random';

// Authored from everyday vocabulary; never imported from a word list or norm set.
export const WORD_BANK: readonly string[] = Object.freeze(`
apple apricot avocado banana berry cherry coconut currant fig grape
guava lemon lime mango melon olive orange papaya peach pear
plum quince raisin rhubarb tomato walnut almond cashew hazelnut peanut
pecan acorn barley bean beet broccoli cabbage carrot celery chickpea
cucumber eggplant fennel garlic ginger kale leek lentil lettuce mushroom
oat onion parsnip pepper potato pumpkin radish rice spinach squash
turnip wheat yam zucchini bread bagel biscuit bun cake cookie
cracker crepe crumpet cupcake doughnut dumpling flour honey jelly muffin
noodle pancake pasta pastry pickle pizza popcorn porridge pretzel pudding
ravioli roll salad sauce scone soup sugar syrup taco toast
toffee truffle waffle yogurt cheese butter cream custard cocoa vanilla
caramel cinnamon clove oregano parsley rosemary sage thyme basil mint
sesame ant badger beaver beetle bison buffalo camel canary cheetah
chicken clam cod cougar crab crane cricket deer dolphin donkey
dove duck eagle elephant falcon ferret finch flamingo fox frog
gazelle gecko giraffe goldfish goose gorilla grouse hamster hare hedgehog
heron horse iguana jaguar kangaroo kitten koala ladybug lamb lemur
leopard lion lizard llama lobster magpie mallard manatee marmot minnow
mongoose moth mouse newt octopus otter owl oyster panda
parakeet peacock pelican penguin pigeon pony porpoise quail rabbit raccoon
raven reindeer robin rooster salmon sardine seal sheep shrimp sloth
snail sparrow squid squirrel starfish stork swan tadpole tapir terrier
tiger tortoise toucan trout tuna turkey turtle walrus warbler whale
wombat wren zebra aster azalea bamboo bark birch blossom bluebell
branch bush cactus cedar daffodil daisy elm fern flower grass
heather holly hyacinth ivy jasmine juniper kelp lavender leaf
lilac lily lotus magnolia maple marigold moss orchid pansy petal
pine poplar poppy reed rose sapling shamrock spruce stem thistle
tulip violet willow boulder brook canyon cliff cloud comet creek
crystal desert dune earth field forest frost garden glacier gravel
hill iceberg island meadow moon mountain ocean pebble planet prairie
puddle rainbow river rock sand shore sky snow spring stream
valley volcano wave wood apron backpack bib blouse bonnet boot
buckle button cap cardigan cloak collar cotton denim dress earmuff
fabric fleece gown helmet jacket jeans kimono linen necklace overall
pajama poncho pocket ribbon ring sandal scarf shirt slipper sweater
swimsuit thimble thread tie towel trouser tunic turban umbrella uniform
velvet vest visor zipper armchair attic awning balcony basket bathtub
bed bench blanket blind bolster bottle brick bucket bureau cabin
cabinet candle carpet carton ceiling chair chimney closet coaster comb
cork couch counter cradle cupboard curtain cushion desk door drawer
fence frame garage gate gazebo hammock hanger hinge hut jar
jug key ladder lantern latch lid lounge mailbox mansion mirror
mop napkin ottoman oven pan panel paper patio pencil pitcher
plate platter porch pot quilt raft shed shelf shutter sieve
sink sofa spoon stair stool straw suitcase table tapestry teapot
tent thermos tray tub vase wall wardrobe window anchor
balloon barge bicycle canoe caravan carriage cart glider gondola kayak
minibus pier railway scooter ship sleigh steamer subway tanker taxi
tractor trailer train tricycle tunnel unicycle wagon wheel yacht zeppelin
aquarium atlas banner baseball baton bell board bookmark bubble camera
canvas chalk checker compass crayon cube cymbal domino drum easel
envelope eraser felt flag flute folder frisbee globe gong guitar
hoop jigsaw kite label lens letter magnet marble medal mosaic
notebook oboe ocarina origami pacifier paint palette parcel photo piano
pinwheel postcard poster prism puppet puzzle radio rattle recorder robot
ruler scale scoop screen screw sequin shaker shovel skate slide
snowman sponge stamp sticker ticket token toy triangle trophy ukulele
violin windmill yarn
`.trim().split(/\s+/));

/** Uniformly shuffle candidates, then enforce prefix separation within this pick. */
export function pickWords(rng: Rng, count: number, exclude: readonly string[] = []): string[] {
  if (!Number.isSafeInteger(count) || count < 0) throw new RangeError('Word count must be a nonnegative integer.');
  const omitted = new Set(exclude.map((word) => word.trim().toLowerCase()));
  const candidates = WORD_BANK.filter((word) => !omitted.has(word));
  if (new Set(candidates.map((word) => word.slice(0, 3))).size < count) {
    throw new RangeError('Not enough distinct word prefixes remain.');
  }
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [candidates[i], candidates[j]] = [candidates[j]!, candidates[i]!];
  }
  const prefixes = new Set<string>();
  const picked: string[] = [];
  for (const word of candidates) {
    if (picked.length === count) break;
    const prefix = word.slice(0, 3);
    if (prefixes.has(prefix)) continue;
    prefixes.add(prefix);
    picked.push(word);
  }
  return picked;
}
