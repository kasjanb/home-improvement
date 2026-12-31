import shoppingListPal from '../../modules/shopping-list-pal/module';
import todo from '../../modules/todo/module';
import homeBills from '../../modules/home-bills/module';
import contactsTrades from '../../modules/contacts-trades/module';
import importantDates from '../../modules/important-dates/module';
import mealPlanner from '../../modules/meal-planner/module';

// To add a module, create modules/<id>/ with a module.ts and list it here. The order is the main-menu order.
export const modules = [shoppingListPal, todo, homeBills, contactsTrades, importantDates, mealPlanner];
